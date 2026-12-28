import * as zh from './words-zh.ts';
// Walk through first use with an installed copy and a real guest. Use a dedicated Windows test account.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sweep } from '../../scripts/sweep.mjs';
import type { State } from '../../src/contract/index.ts';

const [exe, data, out] = process.argv.slice(2) as [string, string, string];
const here = import.meta.dirname, t0 = Date.now(), PORT = 9741;
mkdirSync(out, { recursive: true });
const lines: string[] = [];
let bad = 0, shots = 0;
const say = (text: string) => { const line = `${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}  ${text}`; lines.push(line); console.log(line); };
const check = (name: string, yes: boolean, more = '') => { if (!yes) bad++; say(`${yes ? 'PASS  ' : 'FAIL'} ${name}${more && ` (${more})`}`); };
const rest = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const ps = (file: string, ...args: string[]) => execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(here, file), ...args], { encoding: 'utf8', windowsHide: true }).trim();
const idle = () => Number(ps('idle.ps1'));
const { ELECTRON_RUN_AS_NODE: _, DESKMUSTER_KEY_FROM: keyFrom, ...env } = process.env;

let ui!: ChildProcess, ws!: WebSocket, next = 1;
const got = new Map<number, (m: { result: Record<string, unknown>; error?: { message: string } }) => void>();
const send = (method: string, params = {}) => new Promise<Record<string, unknown>>((ok, no) => {
  const id = next++, late = setTimeout(() => { got.delete(id); no(new Error(`${method} No response`)); }, 15_000);
  got.set(id, (m) => { clearTimeout(late); got.delete(id); if (m.error) no(new Error(m.error.message)); else ok(m.result); });
  ws.send(JSON.stringify({ id, method, params }));
});
async function run<T = void>(code: string): Promise<T> {
  const r = await send('Runtime.evaluate', { expression: `(async()=>{${code}})()`, awaitPromise: true, returnByValue: true }) as { result: { value: T }; exceptionDetails?: { exception?: { description?: string } } };
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'failed');
  return r.result.value;
}
async function open(more: Record<string, string>): Promise<void> {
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
const shot = async (name: string) => { writeFileSync(join(out, `${String(++shots).padStart(2, '0')}-${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data as string, 'base64')); };
const real = (name: string) => ps('window.ps1', 'shot', String(ui.pid), join(out, `${String(++shots).padStart(2, '0')}-${name}.png`));
const state = () => run<State>('return window.__s');
const pc = async () => (await state()).computers[0];
const until = async (what: string, yes: () => Promise<boolean>, ms = 60_000) => { for (const end = Date.now() + ms; !await yes();) { if (Date.now() > end) { await shot('stuck').catch(() => {}); throw new Error(`Timed out waiting for: ${what}`); } await rest(100); } };
const mouse = (type: string, x: number, y: number, more = {}) => send('Input.dispatchMouseEvent', { type, x, y, ...more });
async function tap(x: number, y: number, count = 1): Promise<void> {
  await mouse('mouseMoved', x, y); await rest(80);
  for (let k = 1; k <= count; k++) { await mouse('mousePressed', x, y, { button: 'left', clickCount: k }); await rest(30); await mouse('mouseReleased', x, y, { button: 'left', clickCount: k }); await rest(60); }
}
async function press(words: string, within = 'body'): Promise<void> {
  const at = await run<{ x: number; y: number; hit: boolean } | null>(`const b=[...document.querySelectorAll(${JSON.stringify(`${within} button`)})].filter(b=>(b.innerText.trim()===${JSON.stringify(words)}||b.getAttribute('aria-label')===${JSON.stringify(words)})&&b.getClientRects().length).at(-1);if(!b)return null;const r=b.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return{x,y,hit:b.contains(document.elementFromPoint(x,y))&&!b.disabled}`);
  if (!at?.hit) { await shot('no-button'); throw new Error(`${at ? 'Cannot click' : 'Cannot find'}“${words}”`); }
  await tap(at.x, at.y);
}
const reads = (words: string) => run<boolean>(`return document.body.innerText.includes(${JSON.stringify(words)})`);
const screen = () => run<{ x: number; y: number; w: number; h: number }>("const r=document.querySelector('.solo .scr').getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height}");
const inside = async (fx: number, fy: number, count = 1) => { const r = await screen(); await tap(r.x + r.w * fx, r.y + r.h * fy, count); };
const key = async (code: string, name: string, vk: number, modifiers = 0) => { await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code, key: name, windowsVirtualKeyCode: vk, modifiers }); await rest(12); await send('Input.dispatchKeyEvent', { type: 'keyUp', code, key: name, windowsVirtualKeyCode: vk, modifiers }); await rest(12); };
const keys = async (text: string) => { for (const c of text) await (c === ' ' ? key('Space', ' ', 32) : c === '\n' ? key('Enter', 'Enter', 13) : /\d/.test(c) ? key(`Digit${c}`, c, c.charCodeAt(0)) : key(`Key${c.toUpperCase()}`, c, c.toUpperCase().charCodeAt(0))); };
const told = () => run<string>("return [...document.querySelectorAll('[role=alert],.toast,.note-bar')].map(x=>x.innerText).join(' | ')");

async function finish(code: number): Promise<never> {
  try { await quit(); } catch { /* The window may already be gone. */ }
  if (ui.exitCode === null) try { sweep(dirname(exe), t0, { windows: true }); } catch (e) { say(`Window cleanup failed: ${(e as Error).message}`); }
  writeFileSync(join(out, 'walk.txt'), lines.join('\n'));
  process.exit(code);
}
if (idle() < 300) { say('Computer in use, skipping. '); process.exit(3); }
let ending = false;
const end = (why: string, code: number) => { if (!ending) { ending = true; say(why); void finish(code); } };
process.on('uncaughtException', (e) => { end(`Error: ${e.message}`, 1); });
process.on('unhandledRejection', (e) => { end(`Error: ${(e as Error).message}`, 1); });
setInterval(() => {
  if (existsSync(join(out, 'stop'))) end('Stopped, released slot. ', 4);
  else if (idle() < (Date.now() - t0) / 1000) end('User returned, stopping. ', 3);
}, 4000).unref();

await open({});
await run("await deskmuster.call('setSettings',{language:'en'})");
await rest(1200); real('first-window'); await shot('first');
await press('Create this computer'); await rest(400); await shot('first-no-key');
check('No key on create, focus on key field', await run<boolean>("return document.activeElement?.id==='first-key'"));
await quit();

await open(keyFrom ? { DESKMUSTER_KEY_FROM: keyFrom } : {});
await until('key ready', async () => (await state()).providers?.[0]?.state === 'ok');
await rest(600); await shot('ready');
const t1 = Date.now();
await press(await reads('Create this computer') ? 'Create this computer' : 'New computer');
await rest(300); await shot('pressed');
if (await run<boolean>("return !!document.querySelector('dialog[open]')")) await press('Create', 'dialog');
await until('One computer', async () => !!await pc());
let blank = 0;
for (let k = 1; (await pc())?.state !== 'on'; k++) {
  if (k > 60 || (await pc())?.state === 'failed') throw new Error(`did not start: ${JSON.stringify(await pc())}`);
  if ((await pc())?.state === 'starting' && !await reads('Takes about 30 seconds') && (await pc())?.state === 'starting') blank++;
  if (k <= 12) await shot(`boot-${((Date.now() - t1) / 1000).toFixed(0)}s`);
  await rest(1300);
}
say(`Time from create to ready ${((Date.now() - t1) / 1000).toFixed(1)} s`);
check('Boot status stayed visible', blank === 0, `${blank} blank readings`);
await rest(2500); await shot('on-wall');
{ const r = await run<{ x: number; y: number }>("const r=document.querySelector('.scr .see').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}"); await tap(r.x, r.y); }
await rest(150); await shot('open-150ms'); await rest(900); await shot('solo');

await inside(.12, .982); await rest(1500); await shot('not-yours');
await press('Take over'); await until('under user control', async () => (await pc())?.control === 'you'); await rest(500); await shot('yours');
await inside(.12, .982); await rest(3500); await shot('editor');
await keys('hello 123\n'); await send('Input.insertText', { text: zh.greeting }); await rest(1500); await shot('typed');
await inside(.03, .12, 2); await rest(3500); await shot('desk-icon');
await inside(.5, .5); await rest(500); await shot('clicked');
await press('Hand back to AI'); await until('controlled by AI', async () => (await pc())?.control === 'ai'); await rest(500);
await keys('not for the machine'); await rest(800); await shot('back');

const pid = (await pc())?.screen;
say(ps('window.ps1', 'close', String(ui.pid))); await rest(2000);
check('Closing hides the window, application still running', /visible=False/.test(ps('window.ps1', 'info', String(ui.pid))) && ui.exitCode === null);
check('guest stayed up', (await pc())?.state === 'on' && JSON.stringify((await pc())?.screen) === JSON.stringify(pid));
say(ps('tray.ps1', String(ui.pid))); await rest(400);
check('Restored from tray', /visible=True/.test(ps('window.ps1', 'info', String(ui.pid))));
real('from-tray'); await rest(1500); real('from-tray-later');

await press('Shut down'); await rest(300); await shot('shutting-down');
const t2 = Date.now(); await until('closed', async () => (await pc())?.state === 'off'); await shot('off');
await press('Start'); await rest(400); await shot('start-at-once');
check('Start immediately after shutdown, starts', (await pc())?.state === 'starting', `${(await pc())?.state}, ${Date.now() - t2} ms, ${await told()}`);
await until('restarted', async () => (await pc())?.state === 'on'); await rest(2500); await shot('on-again');
await press('Shut down'); await until('closed again', async () => (await pc())?.state === 'off'); await rest(2500); await shot('off-again');
await press('Delete'); await rest(400); await shot('sure');
await press('Delete'); await until('gone', async () => (await state()).computers.length === 0); await rest(500); await shot('removed');
const ledger = join(data, 'ledger.jsonl');
check('No charges', !existsSync(ledger) || statSync(ledger).size === 0);
end(`Finished, ${shots} screenshots, ${bad} failed checks`, bad ? 1 : 0);
