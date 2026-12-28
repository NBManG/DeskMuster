// Run two guests with a paid model for 120 minutes by default. Create a stop file in the output directory to end early.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { cpus } from 'node:os';
import { dirname, join } from 'node:path';
import { sweep } from '../../../scripts/sweep.mjs';
import { PROTOCOL, type Address, type FromBackend, type State } from '../../../src/contract/index.ts';
import { readLines } from '../../../src/wire/lines.ts';
import { RULES, verdict, type Group, type Job, type Minute, type Soak, type Usage } from './verdict.ts';

const [data, out, long = '120'] = process.argv.slice(2) as [string, string, string?];
const MINUTES = Number(long), COUNT_S = 45, TASK_EVERY = 6, TAKE_EVERY = MINUTES < 30 ? 3 : 15, WALL_EVERY = 5, STOP_AT_USD = RULES.usd - .08, FINISH_MS = 10 * 60_000;
const here = import.meta.dirname, t0 = Date.now(), GB = 2 ** 30, MB = 2 ** 20;
mkdirSync(data, { recursive: true }); mkdirSync(join(out, 'files'), { recursive: true });
const rest = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const lines: string[] = [];
const say = (text: string) => { const line = `${((Date.now() - t0) / 1000).toFixed(0).padStart(5)}  ${text}`; lines.push(line); console.log(line); writeFileSync(join(out, 'log.txt'), `${lines.join('\n')}\n`); };
const ps = (file: string) => execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(here, file)], { encoding: 'utf8', windowsHide: true, maxBuffer: 1e7 }).trim();
const idle = () => Number(ps('idle.ps1'));
if (idle() < 300) { say('Computer in use, skipping. '); process.exit(3); }

const soak: Soak = { planned: MINUTES, minutes: [], jobs: [], broken: [], joins: 0, failedJoins: 0, takeovers: { done: 0, failed: 0 }, usd: 0 };
const keep = () => { writeFileSync(join(out, 'soak.json'), JSON.stringify(soak)); };
const broke = (what: string) => { if (!soak.broken.includes(what)) { soak.broken.push(what); say(`！ ${what}`); } };

writeFileSync(join(data, 'window.json'), JSON.stringify({ theme: 'light', size: null, maximized: true, toldTray: true }));
const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
const port = 9700 + Math.floor(Math.random() * 200);
const ui = spawn(process.execPath, [here, `--remote-debugging-port=${port}`], { env: { ...env, DESKMUSTER_DATA: data }, stdio: 'ignore' });
let leaving = false;
async function stop(why: string, code: number): Promise<void> {
  if (leaving) return;
  leaving = true; say(why); keep();
  try { void run('deskmuster.quit()').catch(() => {}); } catch { /* The window may already be gone. */ }
  const left = () => existsSync(join(data, 'backend.json')) || ui.exitCode === null;
  for (let k = 0; left() && k < 300; k++) await rest(200);
  if (left()) { say('Incomplete cleanup, manual check needed'); code ||= 1; }
  if (ui.exitCode === null) try { sweep(dirname(process.execPath), t0, { windows: true }); } catch (e) { say(`Window cleanup failed: ${(e as Error).message}`); }
  process.exit(code);
}
process.on('uncaughtException', (e) => { broke(`Script error: ${e.message}`); void stop('stopping', 1); });
process.on('unhandledRejection', (e) => { broke(`Script error: ${(e as Error).message}`); void stop('stopping', 1); });
ui.on('exit', () => { if (!leaving) { broke('Window closed'); void stop('stopping', 1); } });

let ws!: WebSocket, next = 1;
const got = new Map<number, (m: { result: Record<string, unknown>; error?: { message: string } }) => void>();
const send = (method: string, params = {}) => new Promise<Record<string, unknown>>((ok, no) => {
  const id = next++, late = setTimeout(() => { got.delete(id); no(new Error(`${method} No response`)); }, 60_000);
  got.set(id, (m) => { clearTimeout(late); got.delete(id); if (m.error) no(new Error(m.error.message)); else ok(m.result); });
  ws.send(JSON.stringify({ id, method, params }));
});
const run = async <T = void>(code: string): Promise<T> => {
  const r = await send('Runtime.evaluate', { expression: `(async()=>{${code}})()`, awaitPromise: true, returnByValue: true }) as { result: { value: T }; exceptionDetails?: { exception?: { description?: string } } };
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'failed');
  return r.result.value;
};
for (let k = 0; ; k++) {
  try {
    const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json() as { url: string; webSocketDebuggerUrl: string }[]).find((p) => p.url.startsWith('app://ui/'));
    if (page) { ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; }); break; }
  } catch { /* The window may already be gone. */ }
  if (k > 400) throw new Error('Window failed to open');
  await rest(50);
}
ws.onmessage = ({ data: d }) => { const m = JSON.parse(d as string) as { id: number; result: Record<string, unknown> }; got.get(m.id)?.(m); };
ws.onclose = () => { if (!leaving) broke('Renderer crashed, or debugger disconnected'); };
await send('Emulation.setFocusEmulationEnabled', { enabled: true });
await run("while(!document.querySelector('.win')) await new Promise(r=>setTimeout(r,20))");
const shot = async (name: string) => { writeFileSync(join(out, `${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data as string, 'base64')); };
const click = (css: string) => run(`document.querySelector(${JSON.stringify(css)}).click()`);
const mouse = (type: string, x: number, y: number, more = {}) => send('Input.dispatchMouseEvent', { type, x, y, ...more });
const NAMED: Record<string, [string, number]> = { ' ': ['Space', 32], '/': ['Slash', 191], '.': ['Period', 190], '-': ['Minus', 189], '\n': ['Enter', 13] };
const keys = async (text: string) => {
  for (const c of text) {
    const [code, vk] = NAMED[c] ?? [`Key${c.toUpperCase()}`, c.toUpperCase().charCodeAt(0)], key = c === '\n' ? 'Enter' : c;
    for (const type of ['rawKeyDown', 'keyUp']) { await send('Input.dispatchKeyEvent', { type, code, key, windowsVirtualKeyCode: vk }); await rest(12); }
  }
};

const address = () => JSON.parse(readFileSync(join(data, 'backend.json'), 'utf8')) as Address;
let state: State | null = null;
const waiting = new Map<number, (r: { ok: boolean }) => void>(), first = address();
const link = connect(first.port, '127.0.0.1');
link.on('error', () => {});
link.on('close', () => { if (!leaving) { broke('Backend disconnected'); void stop('stopping', 1); } });
link.on('connect', () => link.write(`${JSON.stringify({ hello: { protocol: PROTOCOL, token: first.token } })}\n`));
const now = () => state as State;
const starting = new Set<string>();
readLines(link, (line) => {
  const m = JSON.parse(line) as FromBackend;
  if ('update' in m) {
    state = { ...state, ...m.update } as State;
    for (const c of state.computers) { if (c.state === 'on') starting.add(c.id); else if (starting.has(c.id) && !leaving) broke(`${c.name} changed to ${c.state}${c.why ? ` ${c.why}` : ''}`); }
    if (m.update.trouble) broke(`Application error: ${m.update.trouble.kind}`);
  } else if ('reply' in m) waiting.get(m.id)?.(m.reply);
});
const call = (name: string, args: object) => new Promise<boolean>((ok) => { const id = next++; const late = setTimeout(() => { ok(false); }, 60_000); waiting.set(id, (r) => { clearTimeout(late); waiting.delete(id); ok(r.ok); }); link.write(`${JSON.stringify({ id, call: name, args })}\n`); });
const until = async (what: string, yes: () => boolean, ms = 120_000) => { for (const end = Date.now() + ms; !yes();) { if (Date.now() > end) throw new Error(`Timeout waiting for: ${what}`); await rest(100); } };

await until('key ready', () => now()?.providers.some((p) => p.state === 'ok'));
if (!now().computers.length) for (const [name, flag] of [['scroll', 'teal'], ['work', 'ochre']]) if (!await call('createComputers', { name, flag, count: 1, spec: { cores: 2, memory: 3, disk: 40, apps: [] }, image: null })) throw new Error('Cannot create computers');
await until('Both computers ready', () => now().computers.length === 2 && now().computers.every((c) => c.state === 'on'), 180_000);
const a = now().computers[0]!.id, b = now().computers[1]!.id, find = (id: string) => now().computers.find((c) => c.id === id)!;
const pid = (id: string) => { const s = find(id).screen; return s?.kind === 'live' ? s.pid : 0; };
if (await run<boolean>("return !document.querySelector('.wall')")) await run("[...document.querySelectorAll('.back')].at(-1)?.click()");
await rest(4000);
const wall = async () => { if (await run<boolean>("return !!document.querySelector('.solo')")) await click('.back'); await rest(900); };
const solo = async () => { await wall(); await click(`.pc .scr[data-pc="${a}"] .see`); await rest(900); };
const control = async (who: 'you' | 'ai') => { const ok = await call(who === 'you' ? 'takeOver' : 'handBack', { computer: a }); await rest(600); return ok && find(a).control === who; };
if (!await control('you')) throw new Error('Takeover failed');
await solo();
{ const r = await run<{ x: number; y: number; w: number; h: number }>("const r=document.querySelector('.solo .scr').getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height}"), x = r.x + r.w * .161, y = r.y + r.h * .982;
  await mouse('mouseMoved', x, y); await rest(200); await mouse('mousePressed', x, y, { button: 'left', clickCount: 1 }); await rest(40); await mouse('mouseReleased', x, y, { button: 'left', clickCount: 1 }); await rest(3000); }
await keys('chromium --kiosk /usr/share/deskmuster/test/scroll.html\n'); await rest(9000);
if (!await control('ai')) throw new Error('Handback failed');
await shot('start');
const cell = 8 * await run<number>('return devicePixelRatio');

const KINDS = ['calc', 'writer'] as const;
const ASK = {
  calc: (n: number) => `Create an office supply sheet with columns for item, quantity, unit price and amount. Use 12 packs of paper at 23.50, 40 pens at 2.80, 25 folders at 6.40 and 3 staplers at 18.90. Use formulas for the amounts and the total in the last row. Save it as Supplies${n}.xlsx and Supplies${n}.csv.`,
  writer: (n: number) => `Write a notice in Holiday${n}.docx. Center the heading “New Year’s holiday” in bold. The office closes January 1–3, 2027 and reopens January 4. Remind everyone to close doors and windows and turn off the power before leaving. Right-align the signature “Administration” and the date December 25, 2026.`,
};
let doing: { job: Job; before: Set<string>; began: number } | null = null, lastGiven = -TASK_EVERY;
async function give(minute: number): Promise<void> {
  const n = soak.jobs.length + 1, kind = KINDS[(n - 1) % 2]!, job: Job = { n, kind, minute, done: false, saved: 0, right: null, state: 'told', seconds: 0 };
  soak.jobs.push(job); doing = { job, before: new Set(now().tasks.map((t) => t.id)), began: Date.now() }; lastGiven = minute;
  if (!await call('tell', { text: ASK[kind](n), to: b, task: null, files: [] })) job.state = 'refused';
  say(`Run ${n} ${kind} assigned`);
}
async function look(final = false): Promise<void> {
  if (!doing) return;
  const { job, before, began } = doing, mine = now().tasks.filter((t) => !before.has(t.id)), over = Date.now() - began > 15 * 60_000;
  if (mine.length) job.state = mine.map((t) => t.state).join();
  const done = mine.length > 0 && !now().thinking && mine.every((t) => t.state === 'done'), stuck = mine.some((t) => t.state === 'asking');
  if (!done && !stuck && !over && !final && job.state !== 'refused') return;
  doing = null; job.seconds = Math.round((Date.now() - began) / 1000);
  if (done) {
    const folder = join(out, 'files', String(job.n)); mkdirSync(folder, { recursive: true });
    job.done = await call('save', { files: mine.flatMap((t) => t.files.map((f) => f.id)), folder }); job.saved = readdirSync(folder).length;
  } else for (const t of mine) if (t.state !== 'done') { job.state += `: ${t.question?.text ?? 'timeout'}`; await call('cancel', { task: t.id }); }
  say(`Run ${job.n} ${job.done ? `completed, ${job.saved} files` : `unfinished, ${job.state}`}, ${job.seconds} s`); keep();
}

const spent = () => {
  const left = new Map<string, number>(), round = (JSON.parse(process.env.DESKMUSTER_TESTING ?? '{}') as { round?: { name: string } }).round?.name;
  let usd = 0;
  for (const line of readFileSync(join(data, 'ledger.jsonl'), 'utf8').split('\n').slice(0, -1)) {
    const r = JSON.parse(line) as { reserve?: string; settle?: string; usd: number | null; round?: string };
    if (r.reserve) { if (r.round === round) left.set(r.reserve, r.usd ?? 0); } else if (r.settle && left.has(r.settle)) { usd += r.usd ?? 0; left.delete(r.settle); }
  }
  for (const u of left.values()) usd += u;
  return usd;
};
const keeperPid = () => { try { return (JSON.parse(readFileSync(join(data, 'machines/keeper.json'), 'utf8')) as { pid: number }).pid; } catch { return 0; } };
const start = { backend: first.pid, keeper: keeperPid(), a: pid(a), b: pid(b) };
let past: { at: number; cpu: Map<number, number> } | null = null;
function usage(): Partial<Record<Group, Usage>> {
  const all = ps('processes.ps1').split('\n').map((l) => { const [p, up, ws, priv, cpu, ...name] = l.trim().split(' '); return { pid: Number(p), up: Number(up), ws: Number(ws), private: Number(priv), cpu: Number(cpu), name: name.join(' ') }; });
  const at = Date.now(), use: Partial<Record<Group, Usage>> = {}, roots = new Map<number, Group>([[ui.pid as number, 'window'], [start.backend, 'backend'], [start.keeper, 'keeper'], [start.a, 'qemu-a'], [start.b, 'qemu-b']]);
  const byPid = new Map(all.map((p) => [p.pid, p])), was = past;
  const group = (p: (typeof all)[number]): Group | null => { let q: typeof p | undefined = p; for (let k = 0; q && k < 12; k++) { const g = roots.get(q.pid); if (g) return g === 'keeper' && q !== p ? 'net' : g; q = byPid.get(q.up); } return null; };
  for (const p of all) {
    const g = group(p); if (!g) continue;
    const u = use[g] ??= { ws: 0, private: 0, cpu: 0 };
    u.ws += p.ws / MB; u.private += p.private / MB;
    const before = was?.cpu.get(p.pid); if (was && before !== undefined) u.cpu += (p.cpu - before) / 1e4 / (at - was.at) / cpus().length * 100;
  }
  past = { at, cpu: new Map(all.map((p) => [p.pid, p.cpu])) };
  for (const [p, g] of roots) if (!byPid.has(p)) broke(`${g} process exited`);
  for (const u of Object.values(use)) { u.ws = Math.round(u.ws); u.private = Math.round(u.private); u.cpu = +u.cpu.toFixed(2); }
  return use;
}
const disk = (id: string) => { try { return Math.round(statSync(join(data, 'machines', id, 'disk.qcow2')).size / MB); } catch { return NaN; } };

say(`Start, ${MINUTES} minutes, budget ${RULES.usd} USD, Idle ${idle().toFixed(0)} s`);
usage();
const begin = Date.now();
for (let minute = 0; minute < MINUTES && !leaving; minute++) {
  const view: Minute['view'] = minute % WALL_EVERY === WALL_EVERY - 1 ? 'wall' : 'solo';
  if (view === 'wall') await wall(); else await solo();
  if (minute % TAKE_EVERY === TAKE_EVERY - 1) { const ok = await control('you') && (await rest(1500), await control('ai')); if (ok) soak.takeovers.done++; else soak.takeovers.failed++; say(`Take over and hand back: ${ok ? 'success' : 'failure'}`); }
  await look();
  if (!doing && minute - lastGiven >= TASK_EVERY) { if (soak.usd < STOP_AT_USD) await give(minute); else say(`spent ${soak.usd.toFixed(3)} USD, stopping dispatch`); }
  await rest(300);
  await run(`measure.count(${JSON.stringify([a])},${cell})`);
  const from = await run<number>('return performance.now()');
  await rest(COUNT_S * 1000 + 200);
  const rows = (await run<Record<string, number[][]>>('return measure.counted()'))[a] ?? [];
  await run(`measure.off(${JSON.stringify(a)})`);
  const m: Minute = { minute, view, per: Array<number>(COUNT_S).fill(0), pictures: 0, torn: 0, unread: 0, use: usage(), disk: { a: disk(a), b: disk(b) } };
  let last = -1;
  for (const [t = 0, x = -1, y = -1, z = -1] of rows) {
    const i = Math.floor((t - from) / 1000); if (i < 0 || i >= COUNT_S) continue;
    m.pictures++; if (x < 0 || y < 0 || z < 0) m.unread++; else if (x !== y || y !== z) m.torn++;
    if (x >= 0 && x !== last) { last = x; m.per[i] = (m.per[i] ?? 0) + 1; }
  }
  soak.minutes.push(m); soak.usd = spent();
  if (address().pid !== start.backend) broke('backend PID changed');
  if (keeperPid() !== start.keeper) broke('keeper PID changed');
  if (pid(a) !== start.a || pid(b) !== start.b) broke('guest restarted');
  const joins = [...readFileSync(join(data, 'backend.log'), 'utf8').matchAll(/^join (\S+) (.*)$/gm)];
  soak.joins = joins.filter((j) => j[1] === a).length; soak.failedJoins = joins.filter((j) => !j[2]?.includes('"ok":true')).length;
  const sorted = [...m.per].sort((p, q) => p - q), use = (g: Group) => m.use[g] ? `${m.use[g].private}M/${m.use[g].cpu}%` : '?';
  say(`${String(minute + 1).padStart(3)} ${view} ${sorted[22]}/${sorted[2]}/${sorted[0]} frames, torn ${m.torn} corrupt ${m.unread}, window ${use('window')} backend ${use('backend')} keeper ${use('keeper')} network ${use('net')} QEMU ${m.use['qemu-a']?.ws}M/${m.use['qemu-a']?.cpu}% ${m.use['qemu-b']?.ws}M/${m.use['qemu-b']?.cpu}%, disk ${m.disk.a}+${m.disk.b}M, ${soak.usd.toFixed(3)} USD`);
  if (m.unread || m.torn || view === 'wall' || minute % 30 === 0) await shot(`minute-${String(minute + 1).padStart(3, '0')}`);
  keep();
  if (existsSync(join(out, 'stop'))) { await stop('Stopped', 4); break; }
  if (idle() < (Date.now() - t0) / 1000) { await stop('User returned, stopping, discard this run. ', 3); break; }
  const spare = Number((await import('node:os')).freemem()) / GB;
  if (spare < 1.5) { broke(`Windows Available memory ${spare.toFixed(1)} GB`); await stop('stopping', 1); break; }
  await rest(Math.max(0, begin + (minute + 1) * 60_000 - Date.now()));
}
if (!leaving) {
  for (const end = Date.now() + FINISH_MS; doing && Date.now() < end;) { await look(); await rest(1000); }
  await look(true); soak.usd = spent(); await wall(); await shot('end'); keep();
  const result = verdict(soak);
  for (const l of result) say(`${l.ok ? 'PASS  ' : 'FAIL'} ${l.name}${l.more && ` (${l.more})`}`);
  writeFileSync(join(out, 'verdict.json'), JSON.stringify(result, null, 1));
  await stop('End', result.every((l) => l.ok) ? 0 : 1);
}
