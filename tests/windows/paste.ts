// Exercise clipboard transfers between two guests in an isolated Windows test account.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import { sweep } from '../../scripts/sweep.mjs';
import { PROTOCOL, type Address, type FromBackend, type State } from '../../src/contract/index.ts';
import { readLines } from '../../src/wire/lines.ts';

const firstPaste = process.argv[5] === 'first';
const [exe, data, out] = process.argv.slice(2) as [string, string, string];
const here = import.meta.dirname, t0 = Date.now(), PORT = 9742;
mkdirSync(out, { recursive: true });
const lines: string[] = [];
let shots = 0, wrong = 0;
const say = (text: string) => { const line = `${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}  ${text}`; lines.push(line); console.log(line); };
const check = (name: string, yes: boolean, more = '') => { if (!yes) wrong++; say(`${yes ? 'PASS  ' : 'FAIL'} ${name}${more && ` (${more})`}`); };
const rest = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const ps = (file: string, ...args: string[]) => execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(here, file), ...args], { encoding: 'utf8', windowsHide: true }).trim();
const idle = () => Number(ps('idle.ps1'));
const { ELECTRON_RUN_AS_NODE: _, DESKMUSTER_KEY_FROM: _k, ...env } = process.env;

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
const state = () => run<State>('return window.__s');
const pc = async (n: number) => (await state()).computers.find((c) => c.name === `Office ${n}`);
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
const screen = () => run<{ x: number; y: number; w: number; h: number }>("const r=document.querySelector('.solo .scr').getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height}");
const inside = async (fx: number, fy: number, count = 1) => { const r = await screen(); await tap(r.x + r.w * fx, r.y + r.h * fy, count); };
const key = async (code: string, name: string, vk: number, modifiers = 0) => { await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code, key: name, windowsVirtualKeyCode: vk, modifiers }); await rest(12); await send('Input.dispatchKeyEvent', { type: 'keyUp', code, key: name, windowsVirtualKeyCode: vk, modifiers }); await rest(12); };
const keys = async (text: string) => { for (const c of text) await (c === ' ' ? key('Space', ' ', 32) : c === '\n' ? key('Enter', 'Enter', 13) : /\d/.test(c) ? key(`Digit${c}`, c, c.charCodeAt(0)) : key(`Key${c.toUpperCase()}`, c, c.toUpperCase().charCodeAt(0))); };
async function finish(code: number): Promise<never> {
  try { await quit(); } catch { /* The window may already be gone. */ }
  if (ui.exitCode === null) try { sweep(dirname(exe), t0, { windows: true }); } catch (e) { say(`Window cleanup failed: ${(e as Error).message}`); }
  writeFileSync(join(out, 'paste.txt'), lines.join('\n'));
  process.exit(code || (wrong ? 1 : 0));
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

if (process.env.DESKMUSTER_CLIPBOARD !== 'memory') { say('In-memory clipboard required, skipping. '); process.exit(2); }
const chord = async (code: string, name: string, vk: number) => {
  const at = { code: 'ControlLeft', key: 'Control', windowsVirtualKeyCode: 17 };
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...at, modifiers: 2 }); await rest(40);
  await key(code, name, vk, 2); await rest(40);
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...at, modifiers: 0 }); await rest(900);
};
const copy = () => chord('KeyC', 'c', 67), paste = () => chord('KeyV', 'v', 86), all = () => chord('KeyA', 'a', 65), home = () => chord('Home', 'Home', 36);
const right = () => key('ArrowRight', 'ArrowRight', 39), left = () => key('ArrowLeft', 'ArrowLeft', 37);
const words = async (text: string) => { await send('Input.insertText', { text }); await rest(900); };
const heard: string[] = [];
function listen(): void {
  const to = JSON.parse(readFileSync(join(data, 'backend.json'), 'utf8')) as Address, s = connect(to.port, '127.0.0.1');
  s.on('error', () => {});
  s.on('connect', () => { s.write(`${JSON.stringify({ hello: { protocol: PROTOCOL, token: to.token } })}\n`); });
  readLines(s, (line) => { const said = JSON.parse(line) as FromBackend; if ('clipboard' in said) heard.push(said.clipboard.text.trim()); });
}
const taken = async () => { const from = heard.length; await copy(); return heard.slice(from).at(-1) ?? ' (No clipboard update)'; };
const same = (name: string, got: string, want: string) => { check(`${String(shots).padStart(2, '0')}-${name}`, got === want, got === want ? got : `expected “${want}”, got “${got}”`); };
const cell = async (row: number, column: number) => {
  await home(); await copy();
  for (let k = 1; k < row; k++) await key('ArrowDown', 'ArrowDown', 40);
  for (let k = 0; k < column; k++) await right();
  return taken();
};
const page = async () => { await words('.'); await all(); return taken(); };
const hold = async (n: number) => {
  await press('All computers').catch(() => {}); await rest(500);
  const id = (await pc(n))?.id;
  const at = await run<{ x: number; y: number }>(`const r=document.querySelector('.scr[data-pc="${id}"] .see').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}`);
  await tap(at.x, at.y); await rest(1200);
  if ((await pc(n))?.control !== 'you') { await press('Take over'); await until(`User controls Office ${n}`, async () => (await pc(n))?.control === 'you'); }
  await rest(600);
};
async function windowCopy(text: string): Promise<void> {
  const box = await run<{ x: number; y: number } | null>("const e=[...document.querySelectorAll('textarea')].find(e=>e.getClientRects().length&&e.getBoundingClientRect().height>12&&!e.closest('.scr'));if(!e)return null;const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}");
  if (!box) throw new Error('Chat field missing');
  await tap(box.x, box.y); await words(text);
  const picked = await run<string>("const e=document.activeElement;e.select();return e.value.slice(e.selectionStart,e.selectionEnd)");
  if (picked !== text) throw new Error('Test text not selected');
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code: 'KeyC', key: 'c', windowsVirtualKeyCode: 67, modifiers: 2, commands: ['copy'] }); await rest(100);
  await send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyC', key: 'c', windowsVirtualKeyCode: 67, modifiers: 2 }); await rest(500);
  await key('Backspace', 'Backspace', 8); await rest(300);
}
const EDITOR = .12, CALC = .078, BAR = .982;

await open({});
await until('Connected', async () => ((await state()).memory?.total ?? 0) > 0);
await run("await deskmuster.call('setSettings',{language:'en'})");
if (firstPaste) {
  await run("await deskmuster.call('createComputers',{name:'Office 1',flag:'teal',count:1,spec:{cores:2,memory:3,disk:40,apps:[]},image:null})");
  await until('Ready', async () => (await pc(1))?.state === 'on', 120_000);
  await rest(2500);
  listen();
  await hold(1);
  await rehearse();
  await press('Hand back to AI');
  await until('Hand back', async () => (await pc(1))?.control === 'ai');
  say(`22 rounds complete, ${wrong} mismatches`);
  await finish(wrong ? 1 : 0);
}
await run("await deskmuster.call('createComputers',{name:'Office 1',flag:'teal',count:2,spec:{cores:2,memory:3,disk:40,apps:[]},image:null})");
await until('Both computers ready', async () => (await pc(1))?.state === 'on' && (await pc(2))?.state === 'on', 120_000);
await rest(2500);
listen();

await hold(1);
await inside(EDITOR, BAR); await rest(3500);
await paste(); await shot('windows-to-1'); same('windows-to-1', await page(), `${process.env.DESKMUSTER_CLIPBOARD_TEXT ?? ''}.`);
await inside(CALC, BAR); await rest(9000);
await home(); await keys('1\n2\n'); await words('=A1+A2'); await keys('\n');
await home(); await right(); await keys('10\n20\n');
await left(); await copy(); await right(); await paste();
await key('Escape', 'Escape', 27); await rest(500);
await shot('formula'); same('formula', `${await cell(3, 0)} ${await cell(3, 1)}`, '3 30');
await home(); for (let k = 0; k < 3; k++) await right();
await words('Copied from Office 1: 456'); await keys('\n'); await home(); for (let k = 0; k < 3; k++) await right();
{ const got = await taken(); await shot('copied-in-1'); same('copied-in-1', got, 'Copied from Office 1: 456'); }

await hold(2);
await inside(EDITOR, BAR); await rest(3500);
await paste(); await shot('1-to-2'); same('1-to-2', await page(), 'Copied from Office 1: 456.');
await all(); await words('Copied from Office 2: 789'); await all(); await copy(); await rest(600);
await hold(1);
await inside(.5, .5); await rest(400); await home(); for (let k = 0; k < 5; k++) await right();
await paste(); await rest(600); await shot('2-to-1'); same('2-to-1', await cell(1, 5), 'Copied from Office 2: 789');

await home(); await copy();
await windowCopy('Copied from the window: 321');
await inside(.5, .5); await rest(400); await home(); for (let k = 0; k < 7; k++) await right();
await paste(); await rest(600); await shot('window-to-1'); same('window-to-1', await cell(1, 7), 'Copied from the window: 321');
for (const n of [1, 2]) { await hold(n); await press('Hand back to AI'); await until('Hand back', async () => (await pc(n))?.control === 'ai'); }
end(`Finished, ${shots} screenshots, ${wrong ? `${wrong} mismatches` : 'all passed'}`, wrong ? 1 : 0);

async function rehearse(): Promise<void> {
  const fixture = readFileSync(join(here, 'paste-calc.py'), 'utf8').replaceAll('\r', '');
  await inside(.161, BAR); await rest(3000);
  await words(`python3 -IB - <<'END_CALC'\n${fixture}\nEND_CALC\n`);
  const wait = async (prefix: string) => {
    await until(prefix, async () => heard.some(line => line.startsWith(prefix) || line.startsWith('ERROR ')), 55_000);
    const error = heard.find(line => line.startsWith('ERROR '));
    if (error) throw new Error(error);
    return heard.find(line => line.startsWith(prefix))!;
  };
  const ctrl = { code: 'ControlRight', key: 'Control', windowsVirtualKeyCode: 17, location: 2 };
  const pids = new Set<string>();
  for (let n = 1; n <= 22; n++) {
    const ready = await wait(`READY ${n} `);
    const pid = ready.split(' ')[2]!;
    check(`Round ${n} new spreadsheet`, !!pid && !pids.has(pid), ready);
    pids.add(pid);
    await home();
    same(`Round ${n} spreadsheet held old text`, await taken(), `OLD${n}`);
    await windowCopy(`HOST${n}`);
    await inside(.5, .5); await home(); await right();
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...ctrl, modifiers: 2 });
    try {
      await rest(80); await key('KeyV', 'v', 86, 2);
      if (n === 22) {
        await rest(600); await inside(.5, .5);
        await until('paste failure message', () => run<boolean>("return document.body.innerText.includes('Nothing was pasted')"), 850);
        await rest(1450);
        await key('KeyV', 'v', 86, 2);
      }
      await rest(1000);
    } finally {
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...ctrl, modifiers: 0 });
    }
    await shot(`first-${n}`);
    await chord('KeyS', 's', 83);
    await chord('KeyQ', 'q', 81);
    same(`Round ${n} saved content`, await wait(`RESULT ${n} `), `RESULT ${n} ok`);
  }
}
