// Inject ledger write failures in a temporary data directory using a local model endpoint.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { modelInfo, MODELS } from '../../src/backend/models.ts';
import { Ledger } from '../../src/backend/relay/ledger.ts';
import { createRelay } from '../../src/backend/relay/relay.ts';

const [dir] = process.argv.slice(2);
if (!dir) throw new Error('Provide a data directory');
fs.mkdirSync(dir, { recursive: true });
let bad = 0, sent = 0;
const check = (what: string, ok: boolean, more = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${more && `: ${more}`}`); };

const { writeSync, fsyncSync } = fs;
function breaks(how: 'partial write' | 'flush', skip: number): void {
  let k = 0;
  const now = () => k++ === skip;
  const full = () => Object.assign(new Error('test: write error'), { code: 'ENOSPC' });
  if (how === 'flush') fs.fsyncSync = (fd) => { if (now()) throw full(); fsyncSync(fd); };
  else fs.writeSync = ((fd: number, data: Uint8Array | string, ...rest: number[]) => {
    if (!now()) return (writeSync as (...a: unknown[]) => number)(fd, data, ...rest);
    const bytes = Buffer.from(data as string);
    writeSync(fd, bytes, 0, Math.floor(bytes.length / 2));
    throw full();
  }) as typeof fs.writeSync;
  syncBuiltinESMExports();
}
const mend = () => { Object.assign(fs, { writeSync, fsyncSync }); syncBuiltinESMExports(); };

const upstream = createServer((request, response) => {
  request.resume();
  sent++;
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }], usage: { cost: 0.001 } }));
}).listen(0, '127.0.0.1');
await new Promise((ok) => upstream.once('listening', ok));
const url = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
const model = MODELS.find((m) => m.provider === 'openrouter')!.id;

for (const how of ['partial write', 'flush'] as const) for (const [when, skip] of [['before sending', 0], ['after receiving', 1]] as const) {
  const path = join(dir, `${how}-${when}.jsonl`), name = `${how}, ${when}`;
  const relay = createRelay({ ledger: path, url: () => url, route: modelInfo });
  relay.setKey('openrouter', 'sk-or-v1-test-good-demo');
  const port = await relay.listen(null), token = relay.issue({ holder: 't', model, calls: 50, usd: 5 });
  const ask = async () => { const r = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hello' }], max_tokens: 100 }) }); await r.text(); return r.status; };
  const first = await ask(), size = fs.statSync(path).size, before = sent;
  breaks(how, skip);
  const second = await ask();
  mend();
  const grew = fs.statSync(path).size - size;
  if (skip === 0) check(`${name}: Skip unrecorded requests, roll back partial writes`, first === 200 && second === 507 && sent === before && grew === 0, `${second}, grew by ${grew} bytes`);
  else check(`${name}: Return sent requests`, first === 200 && second === 200 && sent === before + 1);
  const third = await ask();
  check(`${name}: Next request succeeded`, third === 200, String(third));
  const used = relay.used('t');
  relay.close(false);
  const said: string[] = [], again = new Ledger(path, undefined, (x) => said.push(x));
  const calls = again.of('t').calls;
  again.close();
  check(`${name}: Reopen ledger, no broken lines, counts match`, !said.length && calls === used.calls && calls === (skip === 0 ? 2 : 3), `${calls} calls${said.join('')}`);
}
upstream.close();
console.log(bad ? ` ${bad} failed checks` : 'All passed');
process.exit(bad ? 1 : 0);
