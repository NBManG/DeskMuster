import { installed, interrupted } from './words-zh.ts';
// This manual test opens Windows applications, starts real guests and incurs model charges.
// Usage: whole.mjs <exe> <data> <output> [scenario] [fixtures] [installer] [cut]
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import { PROTOCOL, type Address, type FromBackend, type State } from '../../src/contract/index.ts';
import { readLines } from '../../src/wire/lines.ts';
import { allowed, find, sweep } from '../../scripts/sweep.mjs';
import { judge, loaded, probe } from './apart.ts';
import { waits } from './waits.ts';
import { scenes, type Scene } from '../acceptance/rehearsal.ts';

const SAY = 'Set up two office computers. I need three files. First, make an Excel sheet called “Printer quotes”. Acme charges 6200 per printer, Beacon 5800 and Cedar 7100. Calculate the total for three printers from each vendor. '
  + 'Second, write a half-page Word document called “Meeting notice”. We’re meeting on July 3 at 2 pm in the large conference room on the third floor to discuss the purchase. Ask everyone to bring a laptop. No need to wait for the quotes. '
  + 'Once the sheet is ready, write a half-page Word document called “Recommendation”. Include all three totals from the sheet and recommend the cheapest vendor.';
const LIMIT = 25 * 60_000;

const [exe, data, out, which, given, setup, cut] = process.argv.slice(2) as [string, string, string, string?, string?, string?, string?];
allowed(dirname(exe), process.env.LOCALAPPDATA ?? '');
const scene: Scene = which && which !== 'look' ? scenes[which] as Scene : { say: SAY, files: [], answers: [], mustAsk: false, tasks: 3 };
const answers = [...scene.answers];
let both = false;
mkdirSync(out, { recursive: true }); if (!setup) mkdirSync(data, { recursive: true });
const t0 = Date.now(), notes: string[] = [];
const say = (text: string) => { const line = `${((Date.now() - t0) / 1000).toFixed(0).padStart(5)}  ${text}`; notes.push(line); console.log(line); };
const rest = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const idle = () => Number(execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, 'idle.ps1')], { encoding: 'utf8', windowsHide: true }).trim());
const away = () => idle() >= Math.min(300, 295 + (Date.now() - t0) / 1000);

let state: State | null = null, next = 1;
const now = (): State => state as State;
const waiting = new Map<number, (reply: { ok: boolean }) => void>();
const link = () => {
  const at = JSON.parse(readFileSync(join(data, 'backend.json'), 'utf8')) as Address, s = connect(at.port, '127.0.0.1');
  s.on('error', () => {});
  s.on('connect', () => s.write(JSON.stringify({ hello: { protocol: PROTOCOL, token: at.token } }) + '\n'));
  readLines(s, (line) => {
    const m = JSON.parse(line) as FromBackend;
    if ('update' in m) { state = { ...state, ...m.update } as State; tell(); } else if ('reply' in m) waiting.get(m.id)?.(m.reply);
  });
  return s;
};
const seen = new Map<string, string>();
const tell = () => {
  if (!state) return;
  const mark = (key: string, text: string) => { if (seen.get(key) !== text) { seen.set(key, text); say(text); } };
  for (const c of state.computers) mark(`c${c.id}`, `computer ${c.name}: ${c.state}${c.why ? ` ${c.why}` : ''}`);
  for (const t of state.tasks) mark(`t${t.id}`, `task ${t.title}: ${t.state}${t.question ? `, question: ${t.question.text}` : ''}`);
  state.talk.forEach((m, k) => mark(`m${k}`, `${m.from}: ${m.text}`));
};

const ps = (code: string, env?: NodeJS.ProcessEnv) => (execFileSync('powershell.exe', ['-NoProfile', '-Command', code], { encoding: 'utf8', windowsHide: true, ...(env ? { env, stdio: 'ignore' } : {}) }) as string | null)?.trim() ?? '';
const running = (more = '') => ps(`Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '${dirname(exe)}\\*' ${more} } | ForEach-Object { $_.ProcessId }`).split(/\s+/).filter(Boolean).map(Number);
async function main(): Promise<number> {
  for (let k = 0; k < 40; k++) { const [pid] = running("-and $_.Name -eq 'DeskMuster.exe' -and $_.CommandLine -notmatch 'main\\.mjs|--type='"); if (pid) return pid; await rest(500); }
  throw new Error('Window failed to open');
}
const quits = (socket: ReturnType<typeof link>) => { const id = next++; return Promise.race([new Promise((ok) => { waiting.set(id, ok); socket.write(JSON.stringify({ id, call: 'quit', args: {} }) + '\n'); }), rest(45_000)]); };

async function install(file: string): Promise<boolean> {
  let good = true;
  const check = (name: string, yes: boolean, more = '') => { good &&= yes; say(`${yes ? 'PASS  ' : 'FAIL'} ${name}${more && ` (${more})`}`); };
  if (existsSync(data) || existsSync(dirname(exe))) throw new Error('Already installed, unrelated installation, left untouched');
  const last = join(dirname(file), 'setup', 'last.txt'), t = Date.now(), read = () => { try { return readFileSync(last, 'utf8').replace(/\uFEFF/g, ''); } catch { return ''; } };
  rmSync(last, { force: true });
  say(`Double click ${file}`);
  try { execFileSync('explorer.exe', [file], { stdio: 'ignore' }); } catch { /* The window may already be gone. */ }
  while (![installed, interrupted].some(marker => read().includes(marker)) && Date.now() - t < 180_000) await rest(200);
  for (const line of read().split(/\r?\n/).filter(Boolean)) say(`  ${line}`);
  if (existsSync(data)) writeFileSync(join(data, 'rehearsal.txt'), out);
  check('Launched automatically after installation', read().includes(installed) && !read().includes(interrupted) && existsSync(exe), `${((Date.now() - t) / 1000).toFixed(0)} s`);
  if (!good) return false;
  ui = { pid: await main() };
  for (let k = 0; k < 150 && !existsSync(join(data, 'backend.json')); k++) await rest(100);
  const socket = link();
  for (const end = Date.now() + 40_000; !now()?.providers.some((p) => p.state === 'ok') && Date.now() < end;) await rest(200);
  check('without test environment variables: key connected', now()?.providers.find((p) => p.id === 'openrouter')?.state === 'ok');
  const images = join(data, 'images'), names = readdirSync(images), card = join(images, names[0] ?? '', 'image.json');
  check('image present, matches installer', names.length === 1 && existsSync(card) && statSync(join(dirname(card), 'base.qcow2')).nlink > 1, names.join());
  await rest(1500);
  say(execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, 'window.ps1'), 'shot', String(ui.pid), join(out, '0-Fresh installation.png')], { encoding: 'utf8', windowsHide: true }).trim());
  hide();
  await quits(socket);
  socket.destroy();
  for (let k = 0; k < 60 && running().length; k++) await rest(500);
  check('exit after inspection, No leftover processes', running().length === 0);
  const book = join(data, 'ledger.jsonl');
  check('No charges', !existsSync(book) || !statSync(book).size);
  const from = join(out, '..', 'copy', 'ledger.jsonl');
  if (existsSync(from)) copyFileSync(from, book);
  rmSync(join(data, 'backend.json'), { force: true });
  state = null;
  return good;
}

let ui: { pid?: number | undefined } | null = null, port = 9600, since = Date.now();
async function show() {
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  since = Date.now();
  if (setup) {
    ps(`Start-Process -FilePath "$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs\\DeskMuster.lnk" -ArgumentList '--remote-debugging-port=${++port}'`, env);
    ui = { pid: await main() };
  } else ui = spawn(exe, [`--remote-debugging-port=${++port}`], { env: { ...env, DESKMUSTER_DATA: data }, stdio: 'ignore' });
  for (let k = 0; k < 400; k++) {
    try {
      const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json() as { url: string; webSocketDebuggerUrl: string }[]).find((p) => p.url.startsWith('app://ui/'));
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
        const got = new Map<number, (m: { result: { result?: { value?: unknown }; data?: string } }) => void>();
        ws.onmessage = ({ data: d }) => { const m = JSON.parse(d as string) as { id: number; result: object }; got.get(m.id)?.(m); };
        const send = (method: string, params = {}) => new Promise<{ result: { result?: { value?: unknown }; data?: string } }>((ok) => { const id = next++; got.set(id, ok); ws.send(JSON.stringify({ id, method, params })); });
        const run = async (code: string) => (await send('Runtime.evaluate', { expression: `(async()=>{${code}})()`, awaitPromise: true, returnByValue: true })).result.result?.value;
        const shot = async (name: string) => { writeFileSync(join(out, `${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data ?? '', 'base64')); say(`Screenshot ${name}`); };
        return { send, run, shot };
      }
    } catch { /* The window may already be gone. */ }
    await rest(50);
  }
  throw new Error('Window failed to open');
}
const hide = () => { if (ui?.pid) sweep(dirname(exe), since, { windows: true }); ui = null; };

async function cutNet(page: Awaited<ReturnType<typeof show>>): Promise<boolean> {
  let good = true;
  const check = (name: string, yes: boolean, more = '') => { good &&= yes; say(`${yes ? 'PASS  ' : 'FAIL'} ${name}${more && ` (${more})`}`); };
  const on = () => now().computers.filter((c) => c.state === 'on').map((c) => c.id), had = on();
  const pids = find(dirname(exe), t0).filter((p) => p.name === 'quicksand-net.exe').map((p) => p.pid);
  check('Both computers running, one network component each', had.length === 2 && pids.length === 2, `process ${pids.join(', ')}`);
  if (!good) return false;
  const t = Date.now();
  sweep(dirname(exe), t0, { pid: pids[0] as number });
  while (on().length === 2 && Date.now() - t < 10_000) await rest(20);
  const lost = now().computers.find((c) => had.includes(c.id) && c.state !== 'on'), other = had.find((id) => id !== lost?.id);
  check('Network component exited, computer stopped', lost?.state === 'failed', `${lost?.name}, ${Date.now() - t} ms, ${lost?.state} ${lost?.why}`);
  await rest(3000);
  const told = await page.run("return document.querySelector('.said')?.innerText ?? ''") as string;
  check('Notice visible on results page', told.includes(lost?.name ?? 'No'), told.replace(/\s+/g, ' '));
  const beside = await page.run("return document.querySelector('.top .down')?.innerText ?? ''") as string;
  check('Sidebar notice on All computers', beside.includes(lost?.name ?? 'No'), beside);
  await page.shot('5-while viewing results');
  await page.run("[...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'All computers')?.click()");
  await rest(1000);
  check('Other computer unaffected', on().length === 1 && on()[0] === other);
  const words = await page.run("return [...document.querySelectorAll('.scr .msg')].map((x) => x.innerText.replace(/\\s+/g, ' ')).join(' / ')") as string;
  check('UI reports network failure', /network|connection|offline/.test(words), words);
  await page.shot('6-One network process stopped');
  await page.run("[...document.querySelectorAll('.scr .msg button')].find((b) => b.innerText.trim() === 'Try again')?.click()");
  const again = Date.now();
  while (on().length < 2 && Date.now() - again < 120_000) await rest(100);
  check('Restart from the UI, Other computer stayed on', on().length === 2, `${((Date.now() - again) / 1000).toFixed(0)} s`);
  await rest(2000);
  await page.shot('7-restarted');
  return good;
}

let result: string;
try {
  if (!away()) { console.log('Computer in use, no window. '); process.exit(3); }
  if (setup && !await install(setup)) throw new Error('Initial launch failed');
  let page = await show();
  for (let k = 0; k < 100 && !existsSync(join(data, 'backend.json')); k++) await rest(100);
  const socket = link();
  for (const end = Date.now() + 40_000; !now()?.providers.some((p) => p.state === 'ok') && Date.now() < end;) await rest(200);
  say(`provider: ${now().providers.map((p) => `${p.id} ${p.state}`).filter((x) => !x.endsWith('none')).join()}`);
  await page.run("await deskmuster.call('setSettings', {language:'en'})");
  await page.shot('1-Start');
  if (which === 'look') {
    const good = now().providers.some((p) => p.state === 'ok');
    hide();
    await quits(socket);
    say(`${good ? 'PASS  ' : 'FAIL'} Reopened from Start menu`);
    writeFileSync(join(out, 'log.txt'), `${notes.join('\n')}\n`);
    process.exit(good ? 0 : 1);
  }
  await page.run(`const b=[...document.querySelectorAll('textarea')].at(-1); b.focus();`);
  await page.send('Input.insertText', { text: scene.say });
  await rest(300);
  await page.shot('2-Single request');
  const ask = (call: string, args: object) => new Promise<{ ok: boolean }>((ok) => { const id = next++; waiting.set(id, ok); socket.write(JSON.stringify({ id, call, args }) + '\n'); });
  if (scene.files.length) {
    const files = scene.files.map((name, k) => ({ id: `rehearsal-${k}`, name, kind: 'sheet' }));
    for (const f of files) await ask('grant', { id: f.id, path: join(given as string, f.name) });
    say(`Request with attachments: ${(await ask('tell', { text: scene.say, to: null, task: null, files })).ok}`);
  } else {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  }
  const began = Date.now();
  let shots = 0;
  let stuck = 0;
  const done = () => { const { tasks } = now(); return tasks.length >= scene.tasks && tasks.every((t) => t.state === 'done'); };
  while (!done() && Date.now() - began < LIMIT) {
    await rest(1000);
    const what = waits(now(), answers.map((a) => a.when));
    if (!what) stuck = 0; else if (!stuck) stuck = Date.now(); else if (Date.now() - stuck >= 8000) { say(`Unhandled question, Cleanup: ${what}`); break; }
    both ||= now().tasks.filter((t) => t.state === 'working').length >= 2;
    for (const t of now().tasks) {
      const k = t.state === 'asking' ? answers.findIndex((a) => a.when.test(t.question?.text ?? '')) : -1, a = answers[k];
      if (a) { answers.splice(k, 1); say(`Scripted reply: ${a.say} ${(await ask('answer', { task: t.id, text: a.say })).ok}`); }
    }
    if (ui && !away()) { say('User returned, Hide window, backend continued'); hide(); }
    if (ui && Date.now() - began > (shots + 1) * 45_000 && shots < 8) await page.shot(`3-during task-${++shots}`);
  }
  await rest(3000);
  say(`${now().tasks.length} tasks, Both computers worked concurrently: ${both}, Unused answers ${answers.length} entries`);
  const right = now().tasks.length === scene.tasks && both && !(scene.mustAsk && answers.length);
  result = now().tasks.every((t) => t.state === 'done') && right ? 'done' : Date.now() - began >= LIMIT ? 'too slow' : 'stopped';
  say(`${result}, Elapsed from request to completion ${((Date.now() - began) / 1000).toFixed(0)} s`);
  if (!ui && away()) page = await show();
  if (ui) { await rest(1500); await page.shot('4-finished'); }
  const files = now().tasks.filter((t) => t.state === 'done').flatMap((t) => t.files.map((f) => f.id));
  const id = next++;
  const reply = await new Promise<{ ok: boolean }>((ok) => { waiting.set(id, ok); socket.write(JSON.stringify({ id, call: 'save', args: { files, folder: out } }) + '\n'); });
  say(`saved ${files.length} files: ${reply.ok}`);
  writeFileSync(join(out, 'state.json'), JSON.stringify(state, null, 1));
  if (ui) {
    const native = loaded(exe, since);
    say(`${native ? 'PASS  ' : 'FAIL'} Display component in renderer process: ${native || 'missing'}`);
    say(`Visible frames from ${now().computers.filter((c) => c.screen?.kind === 'live').length} guests, Renderer isolation: `);
    if (judge(await page.run(`return await ${probe('C:\\Windows\\win.ini')}`) as Record<string, unknown>, (l) => say(`  ${l}`)) || !native) result = 'not apart';
    if (cut && !await cutNet(page)) result = 'cut failed';
  } else { say('FAIL User returned, Window hidden, isolation not tested'); result = 'not apart'; }
  hide();
  await quits(socket);
  say('Exited');
} catch (e) { say(`Error: ${(e as Error).stack}`); result = 'error'; } finally {
  hide();
  writeFileSync(join(out, 'log.txt'), `${notes.join('\n')}\n`);
}
process.exit(result === 'done' ? 0 : 1);
