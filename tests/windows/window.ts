// Use the in-memory clipboard to avoid reading or writing the system clipboard.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import { sweep } from '../../scripts/sweep.mjs';
import { PROTOCOL, type Address, type FromBackend, type State } from '../../src/contract/index.ts';
import { readLines } from '../../src/wire/lines.ts';

export const [exe, data, out] = process.argv.slice(2) as [string, string, string];
const here = import.meta.dirname, t0 = Date.now(), PORT = 9742;
mkdirSync(out, { recursive: true });
const lines: string[] = [];
let shots = 0;
export const say = (text: string) => { const line = `${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}  ${text}`; lines.push(line); console.log(line); };
const check = (name: string, yes: boolean, more = '') => { say(`${yes ? 'PASS  ' : 'FAIL'} ${name}${more && ` (${more})`}`); };
export const rest = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const ps = (file: string, ...args: string[]) => execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(here, file), ...args], { encoding: 'utf8', windowsHide: true }).trim();
const idle = () => Number(ps('idle.ps1'));
const { ELECTRON_RUN_AS_NODE: _, DESKMUSTER_KEY_FROM: _k, ...env } = process.env;

let ui!: ChildProcess, ws!: WebSocket, next = 1;
const got = new Map<number, (m: { result: Record<string, unknown>; error?: { message: string } }) => void>();
export const send = (method: string, params = {}) => new Promise<Record<string, unknown>>((ok, no) => {
  const id = next++, late = setTimeout(() => { got.delete(id); no(new Error(`${method} No response`)); }, 15_000);
  got.set(id, (m) => { clearTimeout(late); got.delete(id); if (m.error) no(new Error(m.error.message)); else ok(m.result); });
  ws.send(JSON.stringify({ id, method, params }));
});
export async function run<T = void>(code: string): Promise<T> {
  const r = await send('Runtime.evaluate', { expression: `(async()=>{${code}})()`, awaitPromise: true, returnByValue: true }) as { result: { value: T }; exceptionDetails?: { exception?: { description?: string } } };
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'failed');
  return r.result.value;
}
export async function open(more: Record<string, string>): Promise<void> {
  ui = spawn(exe, [`--remote-debugging-port=${PORT}`], { env: { ...env, ...more }, stdio: 'ignore' });
  let page: { webSocketDebuggerUrl: string } | undefined;
  for (let k = 0; k < 300 && !page; k++) { await rest(100); page = await fetch(`http://127.0.0.1:${PORT}/json`).then(async (r) => (await r.json() as { url: string; webSocketDebuggerUrl: string }[]).find((p) => p.url.startsWith('app://ui/')), () => undefined); }
  if (!page) throw new Error('Window failed to open');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  ws.onmessage = ({ data: d }) => { const m = JSON.parse(d as string) as { id: number; result: Record<string, unknown> }; got.get(m.id)?.(m); };
  for (let k = 0; ; k++) {
    try { await run("while(!document.querySelector('.win')) await new Promise(r=>setTimeout(r,20)); window.__s={}; deskmuster.onUpdate(u=>Object.assign(window.__s,u));"); break; } catch (e) { if (k === 5) throw e; await rest(200); }
  }
}
async function quit(): Promise<void> {
  void run('deskmuster.quit()').catch(() => {});
  for (let k = 0; k < 200 && (existsSync(join(data, 'backend.json')) || ui.exitCode === null); k++) await rest(200);
  check('Clean exit', ui.exitCode !== null && !existsSync(join(data, 'backend.json')));
}
export const shot = async (name: string) => { writeFileSync(join(out, `${String(++shots).padStart(2, '0')}-${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data as string, 'base64')); };
export const state = () => run<State>('return window.__s');
export const pc = async (n: number) => (await state()).computers.find((c) => c.name === `Office ${n}`);
export const until = async (what: string, yes: () => Promise<boolean>, ms = 60_000) => { for (const end = Date.now() + ms; !await yes();) { if (Date.now() > end) { await shot('stuck').catch(() => {}); throw new Error(`Timed out waiting for: ${what}`); } await rest(100); } };
const mouse = (type: string, x: number, y: number, more = {}) => send('Input.dispatchMouseEvent', { type, x, y, ...more });
export async function tap(x: number, y: number, count = 1): Promise<void> {
  await mouse('mouseMoved', x, y); await rest(80);
  for (let k = 1; k <= count; k++) { await mouse('mousePressed', x, y, { button: 'left', clickCount: k }); await rest(30); await mouse('mouseReleased', x, y, { button: 'left', clickCount: k }); await rest(60); }
}
export async function press(words: string, within = 'body'): Promise<void> {
  const at = await run<{ x: number; y: number; hit: boolean } | null>(`const b=[...document.querySelectorAll(${JSON.stringify(`${within} button`)})].filter(b=>(b.innerText.trim()===${JSON.stringify(words)}||b.getAttribute('aria-label')===${JSON.stringify(words)})&&b.getClientRects().length).at(-1);if(!b)return null;const r=b.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return{x,y,hit:b.contains(document.elementFromPoint(x,y))&&!b.disabled}`);
  if (!at?.hit) { await shot('no-button'); throw new Error(`${at ? 'Cannot click' : 'Cannot find'}“${words}”`); }
  await tap(at.x, at.y);
}
export const screen = () => run<{ x: number; y: number; w: number; h: number }>("const r=document.querySelector('.solo .scr').getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height}");
export const inside = async (fx: number, fy: number, count = 1) => { const r = await screen(); await tap(r.x + r.w * fx, r.y + r.h * fy, count); };
export const key = async (code: string, name: string, vk: number, modifiers = 0) => { await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code, key: name, windowsVirtualKeyCode: vk, modifiers }); await rest(12); await send('Input.dispatchKeyEvent', { type: 'keyUp', code, key: name, windowsVirtualKeyCode: vk, modifiers }); await rest(12); };
export const keys = async (text: string) => { for (const c of text) await (c === ' ' ? key('Space', ' ', 32) : c === '\n' ? key('Enter', 'Enter', 13) : /\d/.test(c) ? key(`Digit${c}`, c, c.charCodeAt(0)) : key(`Key${c.toUpperCase()}`, c, c.toUpperCase().charCodeAt(0))); };
async function finish(code: number): Promise<never> {
  try { await quit(); } catch { /* The window may already be gone. */ }
  if (ui.exitCode === null) try { sweep(dirname(exe), t0, { windows: true }); } catch (e) { say(`Window cleanup failed: ${(e as Error).message}`); }
  if (existsSync(join(data, 'backend.json'))) try { const { pid } = JSON.parse(readFileSync(join(data, 'backend.json'), 'utf8')) as Address; say(sweep(dirname(exe), t0, { pid }).length ? 'Backend did not exit, terminated. check guest and slot cleanup. ' : 'Stale backend record, process missing, or unrelated, left untouched. '); } catch (e) { say(`Backend cleanup failed: ${(e as Error).message}`); }
  writeFileSync(join(out, 'paste.txt'), lines.join('\n'));
  process.exit(code);
}
if (idle() < 300) { say('Computer in use, skipping. '); process.exit(3); }
let ending = false;
export const end = (why: string, code: number) => { if (!ending) { ending = true; say(why); void finish(code); } };
process.on('uncaughtException', (e) => { end(`Error: ${e.message}`, 1); });
process.on('unhandledRejection', (e) => { end(`Error: ${(e as Error).message}`, 1); });
setInterval(() => {
  if (existsSync(join(out, 'stop'))) end('Stopped, released slot. ', 4);
  else if (idle() < (Date.now() - t0) / 1000) end('User returned, stopping. ', 3);
}, 4000).unref();

if (process.env.DESKMUSTER_CLIPBOARD !== 'memory') { say('In-memory clipboard required, skipping. '); process.exit(2); }
export const chord = async (code: string, name: string, vk: number) => {
  const at = { code: 'ControlLeft', key: 'Control', windowsVirtualKeyCode: 17 };
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...at, modifiers: 2 }); await rest(40);
  await key(code, name, vk, 2); await rest(40);
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...at, modifiers: 0 }); await rest(900);
};
export const copy = () => chord('KeyC', 'c', 67), paste = () => chord('KeyV', 'v', 86), all = () => chord('KeyA', 'a', 65), home = () => chord('Home', 'Home', 36);
export const right = () => key('ArrowRight', 'ArrowRight', 39);
export const words = async (text: string) => { await send('Input.insertText', { text }); await rest(900); };
export const look = async (name: string, want: string) => { await shot(name); say(`Screenshot ${String(shots).padStart(2, '0')}-${name}: ${want}`); };
export const hold = async (n: number) => {
  await press('All computers').catch(() => {}); await rest(500);
  const id = (await pc(n))?.id;
  const at = await run<{ x: number; y: number }>(`const r=document.querySelector('.scr[data-pc="${id}"] .see').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}`);
  await tap(at.x, at.y); await rest(1200);
  if ((await pc(n))?.control !== 'you') { await press('Take over'); await until(`User controls Office ${n}`, async () => (await pc(n))?.control === 'you'); }
  await rest(600);
};
export const EDITOR = .12, CALC = .078, BAR = .982;

export const heard: string[] = [];
export async function one(limit = 120_000): Promise<void> {
  await until('Connected', async () => ((await state()).memory?.total ?? 0) > 0);
  await run("await deskmuster.call('setSettings',{language:'en'})");
  await run("await deskmuster.call('createComputers',{name:'Office 1',flag:'teal',count:1,spec:{cores:2,memory:3,disk:40,apps:[]},image:null})");
  await until('Ready', async () => (await pc(1))?.state === 'on', limit);
  await rest(2500);
  const to = JSON.parse(readFileSync(join(data, 'backend.json'), 'utf8')) as Address, s = connect(to.port, '127.0.0.1');
  s.on('error', () => {});
  s.on('connect', () => { s.write(`${JSON.stringify({ hello: { protocol: PROTOCOL, token: to.token } })}\n`); });
  readLines(s, (line) => { const said = JSON.parse(line) as FromBackend; if ('clipboard' in said) heard.push(said.clipboard.text); });
}
export const copied = async (limit = 5000) => { const from = heard.length; await copy(); for (const end = Date.now() + limit; heard.length === from && Date.now() < end;) await rest(50); await rest(200); return heard.slice(from).join('|'); };
export async function hostCopy(text: string): Promise<void> {
  const box = await run<{ x: number; y: number }>("const e=[...document.querySelectorAll('textarea')].find(e=>e.getClientRects().length&&e.getBoundingClientRect().height>12&&!e.closest('.scr'));const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}");
  await tap(box.x, box.y); await words(text); await run('document.activeElement.select()');
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code: 'KeyC', key: 'c', windowsVirtualKeyCode: 67, modifiers: 2, commands: ['copy'] }); await rest(100);
  await send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyC', key: 'c', windowsVirtualKeyCode: 67, modifiers: 2 }); await rest(500);
  await key('Backspace', 'Backspace', 8); await rest(300);
}
