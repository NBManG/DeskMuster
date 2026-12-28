// Replace credential access and model responses in this process only. Reject other network requests.
import child, { type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { PassThrough } from 'node:stream';
import { PROVIDERS } from '../../src/backend/models.ts';
import { reply, type Body, type Typed } from './typing.ts';

export const BORROW = 'Made-Up';
const KEY = 'sk-or-v1-test-good-demo', MODEL = PROVIDERS.find((p) => p.id === 'openrouter')?.url ?? '';

export function pretend(typed: (row: Typed) => void): void {
  const { fetch } = globalThis, { spawn } = child;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === '127.0.0.1') return fetch(input, init);
    if (!url.href.startsWith(`${MODEL}/`)) throw new TypeError(`Blocked connection to ${url.hostname}`);
    if (url.href === `${MODEL}/key`) return Response.json({ data: { limit_remaining: 100 } });
    if (url.href !== `${MODEL}/chat/completions` || typeof init?.body !== 'string') return Response.json({}, { status: 404 });
    return Response.json(reply(JSON.parse(init.body) as Body, typed));
  };
  child.spawn = ((file: string, args: string[] = [], ...more: []) => {
    const code = /powershell/i.test(file) ? Buffer.from(args[args.indexOf('-EncodedCommand') + 1] ?? '', 'base64').toString('utf16le') : '';
    return code.includes('DM.Cred') ? credential(code) : spawn(file, args, ...more);
  }) as typeof spawn;
  syncBuiltinESMExports();
}
function credential(code: string): ChildProcess {
  const known = code.includes(`CredReadW('${BORROW}'`), stdout = new PassThrough();
  const one = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout });
  one.stdin.resume();
  setImmediate(() => { stdout.end(known ? KEY : ''); stdout.on('end', () => one.emit('close', known ? 0 : /CredReadW\('/.test(code) ? 3 : 4)); });
  return one as unknown as ChildProcess;
}
