import { existsSync } from 'node:fs';
import { createServer, request as ask, type IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { reply, type Body, type Typed } from './typing.ts';
import { sample } from './words-zh.ts';

const [box = '', many = '24'] = process.argv.slice(2), want = sample(Number(many)), name = 'Typing';
const rows: Typed[] = [], t0 = Date.now();
const say = (text: string) => { console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}  ${text}`); };
const read = async (from: IncomingMessage) => { const parts: Buffer[] = []; for await (const p of from) parts.push(p as Buffer); return Buffer.concat(parts).toString(); };
createServer((request, response) => {
  void read(request).then((text) => {
    const answer = reply(JSON.parse(text) as Body, (row) => { rows.push(row); });
    if (process.env.SHOW) say(JSON.stringify((answer as { choices: { message: unknown }[] }).choices[0]?.message).slice(0, 500) + '\n   ' + JSON.stringify((JSON.parse(text) as Body).messages.at(-1)).slice(0, Number(process.env.SHOW)));
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
  }).catch((e: unknown) => { say(`Fake model error: ${String(e)}`); response.writeHead(400).end('{}'); });
}).listen(join(box, 'model.sock'));
const call = (method: string, path: string, body?: object) => new Promise<Record<string, unknown>>((ok, no) => {
  const r = ask({ socketPath: join(box, 'daemon.sock'), method, path, headers: { 'content-type': 'application/json' } }, (got) => { void read(got).then((t) => { ok(JSON.parse(t) as Record<string, unknown>); }, no); });
  r.on('error', no); r.end(body && JSON.stringify(body));
});
const rest = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const end = (why: string, code: number): never => { say(why); process.exit(code); };
setTimeout(() => { end('Timeout after 70 seconds', 1); }, 70_000).unref();
while (!existsSync(join(box, 'daemon.sock'))) await rest(200);
await rest(500); say('Guest ready');
const text = `Type this in the editor: 〔${want}〕\n\nSave outputs in the work folder with these exact names: ${name}.docx`;
const begun = await call('POST', '/v1/tasks', { id: 'typing', text, model: { name: 'fake', token: 'none' } });
if (begun.error) end(JSON.stringify(begun), 1);
for (;;) {
  const task = (await call('GET', '/v1/task')) as { state?: string; result?: unknown };
  if (['done', 'failed', 'stopped', 'asking'].includes(task.state ?? '')) { say(`${String(task.state)} ${JSON.stringify(task.result ?? null).slice(0, 300)}`); break; }
  await rest(300);
}
const row = rows.at(-1);
end(row ? `AI typed${row.got === want ? 'matches' : 'mismatch'}: expected “${want}”, got “${row.got}”` : 'AI no input', row?.got === want ? 0 : 1);
