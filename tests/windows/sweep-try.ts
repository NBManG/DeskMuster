// Use copies of node.exe named DeskMuster.exe in the test directory under a and b.
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { find, sweep } from '../../scripts/sweep.mjs';

const top = process.argv[2] as string, a = join(top, 'a'), b = join(top, 'b'), rest = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const LIVE = 'setTimeout(() => {}, 60000)';
const start = (folder: string, code: string, ...more: string[]) => spawn(join(folder, 'DeskMuster.exe'), ['-e', code, '--', ...more], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
let bad = 0;
const check = (name: string, yes: boolean, more: unknown = '') => { if (!yes) bad++; console.log(`${yes ? 'PASS  ' : 'FAIL'} ${name}${yes ? '' : ` ${JSON.stringify(more)}`}`); };
const early = start(a, LIVE), all: ChildProcess[] = [early];
await rest(1500);
const since = Date.now();
const main = start(a, `const c = require('node:child_process').spawn(${JSON.stringify(join(b, 'DeskMuster.exe'))}, ['-e', ${JSON.stringify(LIVE)}], { stdio: 'ignore', windowsHide: true, detached: true }); console.log(c.pid); ${LIVE}`);
const gpu = start(a, LIVE, '--type=gpu-process'), page = start(a, LIVE, '--type=renderer'), backend = start(a, LIVE, 'main.mjs');
all.push(main, gpu, page, backend);
const outside = await new Promise<number>((ok) => main.stdout?.once('data', (d: Buffer) => { ok(Number(d.toString())); }));
await rest(500);
const pids = (list: { pid: number }[]) => list.map((p) => p.pid).sort((x, y) => x - y), are = (list: { pid: number }[], ...want: ChildProcess[]) => pids(list).join() === want.map((c) => c.pid as number).sort((x, y) => x - y).join();
try {
  let got = find(a, since); check('Inspect: four new processes, earlier process excluded', are(got, main, gpu, page, backend), got);
  got = find(a, since, { type: 'renderer' }); check('Identify renderer by type', are(got, page), got);
  got = sweep(a, since, { pid: early.pid as number }); check('Earlier process request rejected', !got.length && alive(early.pid as number), got);
  got = sweep(a, since, { pid: outside }); check('Different directory request rejected', !got.length && alive(outside), got);
  got = sweep(a, since, { type: 'gpu-process' }); check('Stop GPU process only', are(got, gpu) && alive(page.pid as number), got);
  got = sweep(a, since, { windows: true }); check('Stop window only, retain backend', are(got, main, page) && alive(backend.pid as number), got);
  got = sweep(a, since); check('Stop remaining processes', are(got, backend), got);
  await rest(300);
  check('Earlier processes, other directories untouched', alive(early.pid as number) && alive(outside));
  const his = join(process.env.LOCALAPPDATA as string, 'Programs', 'DeskMuster');
  for (const folder of [his, join(his, 'resources'), join(process.env.LOCALAPPDATA as string, 'Programs'), 'C:\\']) { let said = ''; try { find(folder, since); } catch (e) { said = (e as Error).message; } check(`Reject ${folder.slice(-20)}`, said.includes('Refusing cleanup'), said); }
} finally {
  for (const c of all) c.kill();
  sweep(b, since);
}
process.exit(bad ? 1 : 0);
