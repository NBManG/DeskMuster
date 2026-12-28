// Capture the missing-image message for the installer check.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { PROTOCOL, type Address } from '../../src/contract/index.ts';

const [exe, data, to] = process.argv.slice(2) as [string, string, string];
const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
const rest = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
spawn(exe, ['--remote-debugging-port=9731'], { env, stdio: 'ignore', detached: true }).unref();
let page: { webSocketDebuggerUrl: string } | undefined;
for (let k = 0; k < 200 && !page; k++) { await rest(100); page = await fetch('http://127.0.0.1:9731/json').then(async (r) => (await r.json() as { url: string; webSocketDebuggerUrl: string }[]).find((p) => p.url.startsWith('app://ui/')), () => undefined); }
const ws = new WebSocket((page as { webSocketDebuggerUrl: string }).webSocketDebuggerUrl);
await new Promise((ok) => { ws.onopen = ok; });
const got = new Map<number, (r: { result?: { value?: string }; data?: string }) => void>();
ws.onmessage = ({ data: d }) => { const m = JSON.parse(d as string) as { id: number; result: object }; got.get(m.id)?.(m.result); };
let n = 0;
const send = (method: string, params: object) => new Promise<{ result?: { value?: string }; data?: string }>((ok) => { got.set(++n, ok); ws.send(JSON.stringify({ id: n, method, params })); });
const at = JSON.parse(readFileSync(join(data, 'backend.json'), 'utf8')) as Address, s = connect(at.port, '127.0.0.1');
s.write(`${JSON.stringify({ hello: { protocol: PROTOCOL, token: at.token } })}\n${JSON.stringify({ id: 2, call: 'setSettings', args: { language: 'en' } })}\n${JSON.stringify({ id: 1, call: 'createComputers', args: { name: 'Office 1', flag: 'teal', count: 1, spec: { cores: 2, memory: 3, disk: 40, apps: [] }, image: null } })}\n`);
s.resume();
let text = '';
for (let k = 0; k < 100 && !text; k++) { await rest(200); text = (await send('Runtime.evaluate', { expression: `[...document.querySelectorAll('.scr .msg')].map((x) => x.innerText).find((t) => t.includes('system files')) ?? ''` })).result?.value ?? ''; }
await rest(500);
writeFileSync(to, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data ?? '', 'base64'));
console.log(text.replaceAll('\n', ' ') || 'Not found');
process.exit();
