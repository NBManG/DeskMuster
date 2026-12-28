import * as zh from '../words-zh.ts';
// Run the benchmark in a dedicated Windows session. Use Electron in Node mode.
// Usage: run.mjs <data> <output> <computer count> [look|quick|short|full|lost]
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, join } from 'node:path';
import { find, sweep } from '../../../scripts/sweep.mjs';
import type { State } from '../../../src/contract/index.ts';
import { listing, spent, type Proc, type Who } from './processes.ts';
import { clock, rounds, type Echo } from './still.ts';
import { table, type Full } from './table.ts';

const [data, out, count = '1', items = 'look'] = process.argv.slice(2) as [string, string, string?, string?];
const FULL = ['full', 'quick', 'short'].includes(items), QUICK = items === 'quick', SHORT = items === 'short';
const doing = new Set(SHORT ? ['full', 'fps'] : FULL ? ['full', 'fps', 'input'] : items.split(',')), here = import.meta.dirname, t0 = Date.now(), COUNT = Number(count);
mkdirSync(data, { recursive: true }); mkdirSync(out, { recursive: true });
const result: Record<string, unknown> = { at: new Date().toISOString() };
const lines: string[] = [];
const say = (text: string) => { const line = `${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}  ${text}`; console.log(line); if (FULL) { lines.push(line); writeFileSync(join(out, 'log.txt'), `${lines.join('\n')}\n`); } };
const full: Full = { at: new Date().toISOString(), image: '', disk: '', component: '', short: SHORT, cold: [], idle: null, big: [], wall: [], key: null, mouse: null, still: null };
const raw = (name: string, what: object) => { mkdirSync(join(out, 'raw'), { recursive: true }); writeFileSync(join(out, 'raw', `${name}.json`), JSON.stringify(what)); return `raw/${name}.json`; };
const check = (name: string, yes: boolean, more = '') => { say(`${yes ? 'PASS' : 'FAIL'}  ${name}${more && ` (${more})`}`); (result.checks ??= {} as Record<string, boolean>); (result.checks as Record<string, boolean>)[name] = yes; };
const rest = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const idle = () => Number(execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(here, 'idle.ps1')], { encoding: 'utf8', windowsHide: true }).trim());

if (idle() < 300) { say('Computer in use, skipping. '); process.exit(3); }
writeFileSync(join(data, 'window.json'), JSON.stringify({ theme: 'light', size: null, maximized: true, toldTray: true }));
const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
const port = 9700 + Math.floor(Math.random() * 200);
const ui = spawn(process.execPath, [here, `--remote-debugging-port=${port}`], { env: { ...env, DESKMUSTER_DATA: data, DESKMUSTER_BACKEND: 'fake' }, stdio: ['ignore', 'inherit', 'inherit'] });
async function stop(code: number): Promise<never> {
  writeFileSync(join(out, `result-${items.replaceAll(',', '-')}-${t0}.json`), JSON.stringify(result, null, 1));
  if (FULL) { writeFileSync(join(out, 'full.json'), JSON.stringify(full, null, 1)); writeFileSync(join(out, 'table.md'), table(full)); }
  const left = () => existsSync(join(data, 'backend.json')) || ui.exitCode === null;
  try { void run('deskmuster.quit()').catch(() => {}); } catch { /* The window may already be gone. */ }
  for (let k = 0; left() && k < 200; k++) await rest(200);
  if (left()) { say('Incomplete cleanup, manual check needed'); code = 1; }
  if (ui.exitCode === null) try { sweep(dirname(process.execPath), t0, { windows: true }); } catch (e) { say(`Window cleanup failed: ${(e as Error).message}`); }
  process.exit(code);
}
process.on('uncaughtException', (e) => { console.error(e); void stop(1); });
process.on('unhandledRejection', (e) => { console.error(e); void stop(1); });
setInterval(() => { if (idle() < (Date.now() - t0) / 1000) { say('User returned, stopping. '); void stop(3); } }, 5000).unref();

let ws!: WebSocket, next = 1;
const got = new Map<number, (m: { result: Record<string, unknown>; error?: { message: string } }) => void>();
const send = (method: string, params = {}) => new Promise<Record<string, unknown>>((ok, no) => { const id = next++; got.set(id, (m) => { got.delete(id); if (m.error) no(new Error(m.error.message)); else ok(m.result); }); ws.send(JSON.stringify({ id, method, params })); });
const run = async <T = void>(code: string): Promise<T> => {
  const r = await send('Runtime.evaluate', { expression: `(async()=>{${code}})()`, awaitPromise: true, returnByValue: true }) as { result: { value: T }; exceptionDetails?: { exception?: { description?: string } } };
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'failed');
  return r.result.value;
};
let frames: { t: number; data: string }[] | null = null;
for (let k = 0; ; k++) {
  try {
    const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json() as { url: string; webSocketDebuggerUrl: string }[]).find((p) => p.url.startsWith('app://ui/'));
    if (page) { ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; }); break; }
  } catch { /* The window may already be gone. */ }
  if (k > 400) throw new Error('Window failed to open');
  await rest(50);
}
ws.onmessage = ({ data: d }) => {
  const m = JSON.parse(d as string) as { id: number; method?: string; params: { data: string; sessionId: number; metadata: { timestamp: number } }; result: Record<string, unknown> };
  if (m.method === 'Page.screencastFrame') { frames?.push({ t: m.params.metadata.timestamp, data: m.params.data }); void send('Page.screencastFrameAck', { sessionId: m.params.sessionId }); } else got.get(m.id)?.(m);
};
const shot = async (name: string) => { writeFileSync(join(out, `${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data as string, 'base64')); };
await send('Emulation.setFocusEmulationEnabled', { enabled: true });
await run("while(!document.querySelector('.win')) await new Promise(r=>setTimeout(r,20)); window.__s={}; deskmuster.onUpdate(u=>Object.assign(window.__s,u));");
const state = () => run<State>('return window.__s');
const until = async (what: string, yes: (s: State) => boolean, ms = 90_000) => { for (const end = Date.now() + ms; ;) { const s = await state(); if (yes(s)) return s; if (Date.now() > end) throw new Error(`Timeout waiting for: ${what}\n${JSON.stringify(s.computers)}`); await rest(100); } };
const call = async (name: string, args: object) => { const r = await run<{ ok: boolean }>(`return deskmuster.call(${JSON.stringify(name)},${JSON.stringify(args)})`); if (!r.ok) throw new Error(`${name} ${JSON.stringify(r)}`); };
const click = (css: string) => run(`document.querySelector(${JSON.stringify(css)}).click()`);
const mouse = (type: string, x: number, y: number, more = {}) => send('Input.dispatchMouseEvent', { type, x, y, ...more });
const press = async (code: string, key: string, vk: number, modifiers = 0) => { await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code, key, windowsVirtualKeyCode: vk, modifiers }); await rest(12); await send('Input.dispatchKeyEvent', { type: 'keyUp', code, key, windowsVirtualKeyCode: vk, modifiers }); await rest(12); };
const NAMED: Record<string, [string, number]> = { ' ': ['Space', 32], '/': ['Slash', 191], '.': ['Period', 190], '-': ['Minus', 189], '\n': ['Enter', 13] };
const keys = async (text: string) => { for (const c of text) { const [code, vk] = NAMED[c] ?? (/\d/.test(c) ? [`Digit${c}`, c.charCodeAt(0)] : [`Key${c.toUpperCase()}`, c.toUpperCase().charCodeAt(0)]); await press(code, c === '\n' ? 'Enter' : c, vk); } };
const joins = () => (readFileSync(join(data, 'backend.log'), 'utf8').match(/^join /gm) ?? []).length;

const solo = async (id: string) => { if (await run<boolean>("return !!document.querySelector('.solo')")) await click('.back'); await rest(500); await click(`.pc .scr[data-pc="${id}"] .see`); await rest(700); };
const TERMINAL = .161, EDITOR = .12;
async function icon(at: number): Promise<void> {
  const r = await run<{ x: number; y: number; w: number; h: number }>("const r=document.querySelector('.solo .scr').getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height}");
  const x = r.x + r.w * at, y = r.y + r.h * .982;
  await mouse('mouseMoved', x, y); await rest(200);
  await mouse('mousePressed', x, y, { button: 'left', clickCount: 1 }); await rest(40); await mouse('mouseReleased', x, y, { button: 'left', clickCount: 1 });
}
async function open(id: string, page: string): Promise<void> {
  if ((await state()).computers.find((c) => c.id === id)?.control !== 'you') await call('takeOver', { computer: id });
  await solo(id); await rest(300);
  await icon(TERMINAL); await rest(3000);
  await keys(`chromium --kiosk /usr/share/deskmuster/test/${page}\n`);
}
const close = async () => {
 for (let k = 0; k < 2; k++) {
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code: 'AltLeft', key: 'Alt', windowsVirtualKeyCode: 18, modifiers: 1 }); await rest(30);
  await press('F4', 'F4', 115, 1);
  await send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'AltLeft', key: 'Alt', windowsVirtualKeyCode: 18 }); await rest(1500);
 } };
const q = (sorted: number[], p: number) => +(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? NaN).toFixed(1);
function rate(all: number[][], from: number, secs: number) {
  const per = Array<number>(secs).fill(0); let last = -1, torn = 0, unread = 0, pictures = 0;
  for (const [t = 0, a = -1, b = -1, c = -1] of all) {
    if (t < from || t >= from + secs * 1000) continue;
    pictures++; if (a < 0 || b < 0 || c < 0) unread++; else if (a !== b || b !== c) torn++;
    if (a >= 0 && a !== last) { last = a; const i = Math.floor((t - from) / 1000); per[i] = (per[i] ?? 0) + 1; }
  }
  const s = [...per].sort((x, y) => x - y);
  return { median: q(s, .5), worst5: q(s, .05), min: s[0], pictures, torn, unread, per: per.join(' ') };
}
const times = () => cpus().map((c) => c.times);
const busy = (a: ReturnType<typeof times>, b: ReturnType<typeof times>) => { let rested = 0, all = 0; a.forEach((x, n) => { const y = b[n]!; rested += y.idle - x.idle; for (const k of Object.keys(x) as (keyof typeof x)[]) all += y[k] - x[k]; }); return +((1 - rested / all) * 100).toFixed(1); };

const list = (): Proc[] => listing(execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(here, 'processes.ps1')], { encoding: 'utf8', windowsHide: true, maxBuffer: 1e7 }));
async function during<T>(what: () => Promise<T>): Promise<{ got: T; cpu: number; load: number[]; who: Who }> {
  const s = await state(), pidOf = (file: string) => { try { return (JSON.parse(readFileSync(join(data, file), 'utf8')) as { pid: number }).pid; } catch { return 0; } };
  const roots = new Map<number, string>([[ui.pid as number, 'window'], [pidOf('backend.json'), 'backend'], [pidOf('machines/keeper.json'), 'keeper']]);
  for (const c of s.computers) if (c.screen?.kind === 'live') roots.set(c.screen.pid, c.id);
  const before = list(), t = Date.now(), c0 = times(), load: number[] = []; let c1 = c0;
  const tick = setInterval(() => { const n = times(); load.push(busy(c1, n)); c1 = n; }, 1000);
  const got = await what(); clearInterval(tick);
  const cpu = busy(c0, times()), after = list();
  return { got, cpu, load, who: spent(before, after, Date.now() - t, cpus().length, roots, process.pid) };
}

let coldFrom = 0;
await run("document.querySelector(':popover-open')?.hidePopover()");
await until('state', (s) => (s.memory?.total ?? 0) > 0);
if (!(await state()).computers.length) {
  await call('setKey', { provider: 'openrouter', key: 'sk-or-v1-test-good-demo' });
  await until('key', (s) => s.providers[0]?.state === 'ok');
  coldFrom = Date.now();
  await call('setSettings', { language: 'en' });
  await call('createComputers', { name: 'Office 1', flag: 'teal', count: COUNT, spec: { cores: 2, memory: 3, disk: 40, apps: [] }, image: null });
}
await until('created', (s) => s.computers.length === COUNT);
for (const c of (await state()).computers) if (c.state === 'off') await call('start', { computer: c.id });
if (await run<boolean>("return !document.querySelector('.wall')")) await run("[...document.querySelectorAll('.back')].at(-1)?.click()");
const ids = (await state()).computers.map((c) => c.id), a = ids[0] as string, b = ids[1];
if (doing.has('look')) {
  await until('frame visible', (s) => s.computers[0]?.screen?.kind === 'live');
  for (let k = 1; k <= 5; k++) { await shot(`boot-${k}`); await rest(1200); }
}
const on = async (from: number) => {
  const took: Record<string, number> = {};
  for (const end = Date.now() + 90_000; Object.keys(took).length < COUNT;) { for (const c of (await state()).computers) if (c.state === 'on') took[c.id] ??= Date.now() - from; if (Date.now() > end) throw new Error('boot failed'); await rest(50); }
  return took;
};
{ const took = await on(coldFrom || Date.now()); if (coldFrom) full.cold.push({ file: raw('cold-1', { how: 'Create two computers, start together', took }), ms: Object.values(took) }); }
say(`ready, window ${await run<string>('return `${innerWidth}x${innerHeight}@${devicePixelRatio}`')}`);
await rest(4000);

if (doing.has('look')) {
  await shot('wall');
  await solo(a); await shot('solo');
  result.frame = await run('const s=document.querySelector(".solo .scr").getBoundingClientRect(),d=devicePixelRatio;return {frame:[s.width*d,s.height*d],room:[innerWidth*d,innerHeight*d]}');
  say(`Full view bounds ${JSON.stringify(result.frame)}`);
  const before = joins();
  frames = []; await send('Page.startScreencast', { format: 'png', maxWidth: 960, maxHeight: 600, everyNthFrame: 1 });
  for (let k = 0; k < 6; k++) { await click('.back'); await rest(450); await click(`.pc .scr[data-pc="${a}"] .see`); await rest(450); }
  await send('Page.stopScreencast');
  mkdirSync(join(out, 'swap'), { recursive: true }); frames.forEach((f, k) => writeFileSync(join(out, 'swap', `${String(k).padStart(3, '0')}.png`), Buffer.from(f.data, 'base64')));
  say(`Resized and captured ${frames.length} frames`); frames = null;
  check('Toggled grid and full view 12 times without reconnecting', joins() === before, `${before} connections`);

  await call('takeOver', { computer: a }); await rest(500); await shot('yours');
  say(`focus ${await run<string>("const e=document.activeElement;return document.hasFocus()+' '+e.tagName+' '+e.className+' '+e.parentElement?.className")}`);
  await icon(EDITOR); await rest(3500);
  await send('Input.insertText', { text: zh.imeText }); await rest(700);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code: 'ControlLeft', key: 'Control', windowsVirtualKeyCode: 17, modifiers: 2 }); await rest(20);
  await press('KeyV', 'v', 86, 2);
  await send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'ControlLeft', key: 'Control', windowsVirtualKeyCode: 17 });
  await keys(' then keys'); await rest(1500); await shot('typed');
  await call('handBack', { computer: a }); await rest(500);
  await keys('not for the machine'); await rest(800); await shot('back');

  const pid = (s: State) => { const x = s.computers[0]?.screen; return x?.kind === 'live' ? x.pid : 0; }, old = pid(await state()), was = joins();
  await call('shutDown', { computer: a }); await until('closed', (s) => s.computers[0]?.state === 'off');
  const offAt = Date.now(); while (!await call('start', { computer: a }).then(() => true, () => false)) { if (Date.now() - offAt > 15_000) throw new Error('Restart failed after shutdown'); await rest(200); }
  say(`closed ${Date.now() - offAt} ms can restart after`); await until('restarted', (s) => s.computers[0]?.state === 'on' && pid(s) !== old);
  await rest(3000); await shot('again');
  check('Reconnected after restart', joins() > was);
}

if (doing.has('full')) {
  const images = process.env.DESKMUSTER_IMAGES as string; full.image = readFileSync(join(images, 'current.txt'), 'utf8').trim();
  full.disk = (JSON.parse(readFileSync(join(images, full.image, 'image.json'), 'utf8')) as { sha256: Record<string, string> }).sha256['base.qcow2'] ?? '';
  full.component = createHash('sha256').update(readFileSync(join(here, 'dist/native/screen.node'))).digest('hex');
  for (let k = 2; k <= (SHORT ? 1 : QUICK ? 2 : 3); k++) {
    for (const id of ids) await call('shutDown', { computer: id });
    await until('All stopped', (s) => s.computers.every((c) => c.state === 'off'));
    await rest(3000); const from = Date.now();
    await Promise.all(ids.map(async (id) => { while (!await call('start', { computer: id }).then(() => true, () => false)) { if (Date.now() - from > 15_000) throw new Error('Restart failed after shutdown'); await rest(100); } }));
    const took = await on(from); full.cold.push({ file: raw(`cold-${k}`, { how: 'Restart after shutdown, Both computers', took }), ms: Object.values(took) });
  }
  say(`Cold start ${JSON.stringify(full.cold.map((c) => c.ms))}`);
  if (!SHORT) {
    await rest(QUICK ? 5000 : 30_000); await shot('idle');
    const d = await during(() => rest(QUICK ? 10_000 : 60_000));
    full.idle = { file: raw('idle', d), cpu: d.cpu, who: d.who }; say(`Idle ${JSON.stringify(d.who)}`);
  }
}

if (['fps', 'ui', 'outside'].some((x) => doing.has(x))) {
  if (b) { await open(b, 'scroll.html'); await rest(1500); }
  await open(a, 'scroll.html'); await rest(9000); await shot('moving');
  const dpr = await run<number>('return devicePixelRatio'), cell = 8 * dpr, secs = 60;
  const measured = async (length: number) => {
    await run(`measure.count(${JSON.stringify(ids)},${cell})`);
    const from = await run<number>('return performance.now()'), c0 = times();
    await rest(length * 1000);
    const cpu = busy(c0, times()), rows = await run<Record<string, number[][]>>('return measure.counted()');
    return { cpu, ...Object.fromEntries(ids.map((id) => [id, rate(rows[id] ?? [], from, length)])) };
  };
  const outside = async () => {
    result.changesOutside = await run<string[]>("const n=[],t=performance.now();const o=new MutationObserver(l=>{for(const m of l)if(!(m.target.closest?.('.scr')??m.target.parentElement?.closest('.scr,time')))n.push(Math.round(performance.now()-t)+' '+m.type+' '+(m.attributeName??'')+' '+(m.target.className||m.target.parentElement?.className||m.target.nodeName))});o.observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true});await new Promise(r=>setTimeout(r,3000));o.disconnect();return n");
    say(`Changes outside frames ${JSON.stringify(result.changesOutside)}`);
  };
  if (doing.has('outside')) await outside();
  if (doing.has('full')) {
    const length = QUICK ? 10 : 60, once = async (view: 'big' | 'wall', k: number) => {
      const d = await during(() => measured(length)), pick = (id: string) => { const { median, worst5, min, pictures, torn, unread } = d.got[id as keyof typeof d.got] as unknown as ReturnType<typeof rate>; return { id, median, worst5, min, pictures, torn, unread }; };
      full[view].push({ file: raw(`${view}-${k}`, d), cpu: d.cpu, who: d.who, seen: (view === 'big' ? [a] : ids).map(pick) }); say(`${view} ${k} ${JSON.stringify(full[view].at(-1))}`);
    };
    for (let k = 1; k <= (QUICK || SHORT ? 1 : 3); k++) await once('big', k);
    await click('.back'); await rest(1500); await shot('wall-moving');
    for (let k = 1; k <= (QUICK || SHORT ? 1 : 3); k++) await once('wall', k);
  } else if (doing.has('fps')) {
    result.big = await measured(secs); say(`Full view ${JSON.stringify(result.big)}`);
    check('No full view freeze for one second', (result.big as Record<string, { min: number }>)[a]!.min >= 20);
    await click('.back'); await rest(1000);
    result.wall = await measured(20); say(`Two tiles ${JSON.stringify(result.wall)}`);
    await solo(a);
  }
  if (doing.has('ui')) {
    for (let k = 1; k <= 14; k++) await call('tell', { text: `Prepare Example ${k}`, to: null, task: null, files: [] });
    await until('queued', (s) => s.tasks.length >= 12, 60_000).catch(() => say('Not enough queued tasks'));
    await run("document.querySelectorAll('.more').forEach(b=>b.click()); await new Promise(r=>setTimeout(r,800))");
    const watch = () => run('window.__f=[];let last=performance.now();window.__t=last;const go=()=>{const n=performance.now();window.__f.push(n-last);last=n;window.__r=requestAnimationFrame(go)};window.__r=requestAnimationFrame(go)');
    const read = () => run<object>('cancelAnimationFrame(window.__r);const f=window.__f.slice(2).sort((a,b)=>a-b),q=p=>+f[Math.min(f.length-1,Math.floor(f.length*p))].toFixed(1),T=(performance.now()-window.__t)/1000;return{fps:+(f.length/T).toFixed(1),median:q(.5),p95:q(.95),p99:q(.99),worst:+f.at(-1).toFixed(1)}');
    const done = async (name: string) => { result[name] = await read(); say(`${name} ${JSON.stringify(result[name])}`); };
    const list = await run<{ x: number; y: number }>("const r=document.querySelector('.list').getBoundingClientRect();return{x:r.x+80,y:r.y+200}");
    await shot('ui');
    for (const where of ['solo', 'wall']) {
      if (where === 'wall') { await run("document.querySelector('.back')?.click()"); await rest(800); }
      await watch();
      for (let k = 0; k < 200; k++) { await mouse('mouseWheel', list.x, list.y, { deltaX: 0, deltaY: Math.floor(k / 20) % 2 ? -60 : 60 }); await rest(16); }
      await done(`scroll-${where}`);
      await run("document.querySelector('.list').scrollTop=0"); await watch();
      for (let k = 0; k < 12; k++) { await run(`document.querySelectorAll('[data-group=next] .hit')[${k % 4}]?.click()`); await rest(300); }
      await run("document.querySelector('.open .hit')?.click()"); await done(`expand-${where}`);
    }
    await watch();
    for (let k = 0; k < 12; k++) { await run(`(document.querySelector('.back')??document.querySelector('.pc .see')).click()`); await rest(350); }
    await done('zoom');
    const row = await run<{ x: number; y: number } | null>("const r=[...document.querySelectorAll('.can-drag')][2]?.getBoundingClientRect();return r?{x:r.x+60,y:r.y+14}:null");
    if (row) {
      await watch();
      await mouse('mouseMoved', row.x, row.y); await mouse('mousePressed', row.x, row.y, { button: 'left', clickCount: 1 });
      for (let k = 0; k <= 300; k++) { const at = k / 300; await mouse('mouseMoved', row.x + 200 + 700 * (.5 - .5 * Math.cos(at * 12)), 200 + 250 * (.5 - .5 * Math.cos(at * 7)), { button: 'left', buttons: 1 }); await rest(8); }
      await press('Escape', 'Escape', 27); await mouse('mouseReleased', row.x, row.y, { button: 'left', clickCount: 1 });
      await done('drag');
    }
    await outside();
  }
  await solo(a); await rest(300); await close();
}

if (doing.has('lost')) {
  await open(a, 'scroll.html'); await rest(8000);
  const look = async () => {
    const r = await run<{ x: number; y: number; width: number; height: number }>(`const r=(document.querySelector('.solo .scr')??document.querySelector('.pc .scr[data-pc="${a}"]')).getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height}`);
    const png = (await send('Page.captureScreenshot', { format: 'png', clip: { ...r, scale: 1 } })).data as string;
    return run<{ light: number; sum: number }>(`const p=await createImageBitmap(new Blob([Uint8Array.from(atob('${png}'),c=>c.charCodeAt(0))])),c=new OffscreenCanvas(p.width,p.height),x=c.getContext('2d');x.drawImage(p,0,0);const d=x.getImageData(0,0,p.width,p.height).data;let n=0,sum=0,all=0;for(let i=0;i<d.length;i+=4){const v=d[i]+d[i+1]+d[i+2];all+=v;n++;sum=(sum*31+v)|0} return{light:Math.round(all/n/3),sum}`);
  };
  const moving = async () => { const one = await look(); await rest(300); const two = await look(); return { light: two.light, moves: one.sum !== two.sum }; };
  const HERE = dirname(process.execPath), gpu = () => find(HERE, t0, { type: 'gpu-process' }).map((p) => p.pid).join(', ');
  const back = async (name: string, kept: { light: number; moves: boolean }) => {
    const from = Date.now(), lost = () => run<{ made: number; lost: boolean }>('return measure.contexts()'), good = async () => seen.moves && Math.abs(seen.light - kept.light) < 25 && !(await lost()).lost; let seen = await moving();
    while (!await good() && Date.now() - from < 9000) { await rest(200); seen = await moving(); }
    const yes = kept.moves && await good(); check(name, yes, `${((Date.now() - from) / 1000).toFixed(1)} s, brightness ${kept.light} → ${seen.light}, movement ${seen.moves}, ${JSON.stringify(await lost())}`);
    if (!yes) await shot(`black-${name}`);
  };
  const views: [string, () => Promise<unknown>][] = [
    ['Take over', async () => {}],
    ['Full view', () => call('handBack', { computer: a })],
    ['Tile', () => click('.back')],
  ];
  for (const [view, go] of views) {
    await go(); await rest(1200);
    const kept = await moving(); say(`${view} initial ${JSON.stringify(kept)}`);
    await run('measure.lose()'); await rest(500); say(`${view} lost ${JSON.stringify(await moving())}`);
    await run('measure.restore()'); await back(`${view}, restored`, kept);
    await run('measure.lose()'); await back(`${view}, permanent loss`, kept);
    if (view !== 'Full view') { const cut = sweep(HERE, t0, { type: 'gpu-process' }); say(`GPU process terminated ${cut.map((p) => p.pid).join(', ')}`); check(`${view}, GPU process exit verified`, cut.length === 1); await back(`${view}, GPU process gone`, kept); say(`current GPU process ${gpu()}`); }
  }
  await call('takeOver', { computer: a }); await solo(a); await close(); await open(a, 'echo.html'); await rest(7000);
  await run('measure.lose()'); await rest(5000);
  const at = await run<{ x: number; y: number }>("const r=document.querySelector('.solo .scr').getBoundingClientRect();return{x:r.x+80,y:r.y+80}");
  const k0 = await look(); await press('KeyA', 'a', 65); await rest(500); const k1 = await look(); check('After replacing canvas, keyboard works', k0.sum !== k1.sum);
  await mouse('mouseMoved', at.x, at.y); await rest(300); const m0 = await look();
  await mouse('mousePressed', at.x, at.y, { button: 'left', clickCount: 1 }); await rest(30); await mouse('mouseReleased', at.x, at.y, { button: 'left', clickCount: 1 }); await rest(500);
  const m1 = await look(); check('After replacing canvas, mouse works', m0.sum !== m1.sum); await shot('lost-end');
}

if (doing.has('input')) {
  if (b && !doing.has('fps')) { await open(b, 'scroll.html'); await rest(1000); }
  await open(a, 'echo.html'); await rest(7000); await shot('echo');
  const at = await run<{ x: number; y: number }>("const r=document.querySelector('.solo .scr').getBoundingClientRect();return{x:r.x+80,y:r.y+80}");
  for (const kind of ['key', 'mouse']) {
    await run(`measure.echo(${JSON.stringify(a)})`);
    if (kind === 'mouse') await mouse('mouseMoved', at.x, at.y);
    const all = await during(async () => { for (let k = 0; k < (QUICK ? 23 : 123); k++) {
      if (kind === 'key') await press('KeyA', 'a', 65);
      else { await mouse('mousePressed', at.x, at.y, { button: 'left', clickCount: 1 }); await rest(20); await mouse('mouseReleased', at.x, at.y, { button: 'left', clickCount: 1 }); }
      await rest(100 + Math.random() * 100);
    } });
    const each = (await run<number[]>('return measure.echoed()')).slice(3), s = [...each].sort((x, y) => x - y);
    const sum = { sent: QUICK ? 20 : 120, seen: s.length, median: q(s, .5), p95: q(s, .95), max: q(s, 1) }; result[kind] = sum; say(`${kind} ${JSON.stringify(sum)}`);
    if (FULL) full[kind as 'key' | 'mouse'] = { file: raw(kind, { ...all, each }), cpu: all.cpu, who: all.who, ...sum };
  }
  await run(`measure.off(${JSON.stringify(a)})`);
}
if (doing.has('full')) {
  if (doing.has('input')) await close();
  if (b) { await solo(b); await rest(300); await close(); }
  for (const id of ids) { await open(id, 'still.html'); await rest(7000); } await shot('still');
  const cell = 8 * await run<number>('return devicePixelRatio'), one = QUICK ? 1 : SHORT ? 7 : 10, took = 32_600;
  await run(`measure.still(${JSON.stringify(ids)},${cell})`);
  const pages = async () => run<{ rows: Record<string, number[][]>; keys: Record<string, Echo[]> }>('return measure.stilled()'), host = () => run<number>('return performance.now()');
  const tune = async (id: string) => {
    if ((await state()).computers.find((c) => c.id === id)?.control !== 'you') await call('takeOver', { computer: id });
    await solo(id); const was = (await pages()).keys[id]!.length;
    for (let k = 0; k < 25; k++) { await press('KeyA', 'a', 65); await rest(120 + Math.random() * 80); }
    const c = clock((await pages()).keys[id]!.slice(was)); if (!c) throw new Error('Clock sync failed');
    await call('handBack', { computer: id }); await rest(300); return c;
  };
  const d = await during(async () => {
    const first: Record<string, Awaited<ReturnType<typeof tune>>> = {}, spans: Record<string, [number, number]> = {};
    for (const id of [...ids].reverse()) first[id] = await tune(id);
    await click('.back'); await rest(1000); let from = await host(); await rest(one * took + 7000); spans.wall = [from, await host()];
    await solo(a); from = await host(); await rest(one * took + 3000); spans.big = [from, await host()];
    const last: typeof first = {}; for (const id of ids) last[id] = await tune(id);
    return { first, last, spans, ...await pages() };
  });
  const { first, last, spans, rows } = d.got, of = (id: string, view: 'wall' | 'big') => rounds(rows[id]!, first[id]!, last[id]!, ...spans[view]!).map((r) => ({ view, id, ...r }));
  const all = [...ids.flatMap((id) => of(id, 'wall')), ...of(a, 'big')];
  full.still = { file: raw('still', { ...d, all }), cpu: d.cpu, who: d.who, rounds: all, error: Math.max(...ids.flatMap((id) => [first[id]!.error, last[id]!.error])) };
  say(`Idle recovery ${JSON.stringify(full.still)}`); await run(ids.map((id) => `measure.off(${JSON.stringify(id)})`).join(';'));
}
if (existsSync(join(data, 'backend.log'))) say(`Total connections ${joins()} times`);
await stop(0);
