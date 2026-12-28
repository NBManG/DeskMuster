import * as zh from './words-zh.ts';
// Run with Electron in Node mode on Windows. Arguments: data, QEMU, images, keeper script and case.
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHands } from '../../src/backend/hands/client.ts';
import type { Machine } from '../../src/backend/machines/index.ts';
import { KeeperMachines } from '../../src/backend/machines/keeper.ts';
import { alive } from '../../src/wire/launch.ts';

const [data, qemu, images, script, what, more] = process.argv.slice(2) as [string, string, string, string, string, string?];
const dir = join(data, 'machines'), seen = new Map<string, Machine>(), tokens = new Set<string>(), t0 = Date.now();
const say = (text: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}  ${text}`);
const check = (name: string, yes: boolean, more = '') => { say(`${yes ? 'PASS' : 'FAIL'}  ${name}${more && ` (${more})`}`); if (!yes) process.exitCode = 1; };
const rest = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const until = async (yes: () => boolean, ms = 30_000) => { for (const end = Date.now() + ms; !yes() && Date.now() < end;) await rest(50); return yes(); };
const env: Record<string, string> = { DESKMUSTER_QEMU: qemu, DESKMUSTER_IMAGES: images };
const open = () => {
  const m = new KeeperMachines({ dir, script, env });
  m.onChange = (x) => { seen.set(x.id, x); if (x.agent) tokens.add(x.agent.token); say(`      ${x.id} ${x.state} ${x.why ?? ''} ${x.pid ?? ''}`); };
  return m;
};
const spec = { cores: 2, memory: 3, disk: 40, apps: [] }, display = { width: 2560, height: 1440, scale: 1.5 };
const pids = () => execFileSync('tasklist.exe', ['/FO', 'CSV', '/NH', '/FI', 'IMAGENAME eq qemu-system-x86_64.exe'], { encoding: 'latin1', windowsHide: true });
const keeperPid = () => (JSON.parse(readFileSync(join(dir, 'keeper.json'), 'utf8')) as { pid: number }).pid;
const lines = () => execFileSync('powershell.exe', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'qemu|DeskMuster' } | ForEach-Object { $_.CommandLine }"], { encoding: 'utf8', windowsHide: true });
const size = (pid: number) => { const [ws, priv] = execFileSync('powershell.exe', ['-NoProfile', '-Command', `$p=Get-Process -Id ${pid}; "$($p.WorkingSet64) $($p.PrivateMemorySize64)"`], { encoding: 'utf8', windowsHide: true }).trim().split(' ').map((n) => Math.round(Number(n) / 2 ** 20)); return { ws: ws as number, priv: priv as number }; };
const leaks = (root: string): string[] => readdirSync(root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name)).filter((f) => { const b = readFileSync(f); return [...tokens].some((t) => b.includes(t)); });

const hands = createHands();
let m = open();
const works = async (id: string) => { const a = seen.get(id)?.agent; if (!a) return false; try { await hands.files(a); return true; } catch { return false; } };

if (what === 'client') {
  for (const x of await m.connect({ relay: 18_791 })) seen.set(x.id, x);
  for (const id of ['pc-1', 'pc-2']) await m.create({ id, spec, display, image: null });
  await Promise.all(['pc-1', 'pc-2'].map((id) => m.start(id)));
  writeFileSync(more as string, JSON.stringify([...seen.values()]));
  setInterval(() => {}, 1000);
} else {
  if (what === 'rounds' || what === 'one') {
    await m.connect({ relay: 18_791 });
    for (let k = 1; k <= (what === 'one' ? 1 : 3); k++) {
      const ids = what === 'one' ? ['pc-1'] : [`pc-${k}a`, `pc-${k}b`];
      let t = Date.now();
      for (const id of ids) await m.create({ id, spec, display, image: null });
      const made = Date.now() - t; t = Date.now();
      await Promise.all(ids.map((id) => m.start(id)));
      const first = Date.now() - t, was = ids.map((id) => seen.get(id) as Machine);
      check(`Run ${k} : ${ids.length} computers created, boot, API available`, (await Promise.all(ids.map(works))).every(Boolean), `create ${made} ms, boot ${first} ms`);
      if (k === 1) {
        const all = lines(), { ws, priv } = size(keeperPid());
        check('No tokens on command line', all.includes('opt/deskmuster/boot') && ![...tokens].some((x) => all.includes(x)));
        check('Keeper memory for two computers stays under 80 MB', Math.max(ws, priv) <= 80, `working set ${ws}, private ${priv}`);
        const typed = await m.typeText(ids[0] as string, zh.mixedText).then(() => 'typed', (e: Error) => e.message);
        await m.setClipboard(ids[0] as string, 'Clipboard');
        check('Typing and clipboard helpers replied', /No program takes text|typed/.test(typed));
      }
      t = Date.now();
      await Promise.all(ids.map((id) => m.shutDown(id)));
      check('Shutdown, QEMU exited', was.every((x) => !alive(x.pid as number)), `${Date.now() - t} ms`);
      t = Date.now();
      await m.start(ids[0] as string);
      const now = seen.get(ids[0] as string) as Machine;
      check('Restart, new token and PID', await works(ids[0] as string) && now.agent?.token !== was[0]?.agent?.token && now.pid !== was[0]?.pid, `${Date.now() - t} ms`);
      check('No tokens in saved files, including disks', leaks(data).length === 0, leaks(data).join());
      await Promise.all(ids.map((id) => m.remove(id)));
      check('Delete, files and processes removed', ids.every((id) => !existsSync(join(dir, id))) && !alive(now.pid as number));
    }
  } else if (what === 'backend') {
    const note = join(data, 'client.json');
    rmSync(note, { force: true });
    const child = spawn(process.execPath, [process.argv[1] as string, data, qemu, images, script, 'client', note], { stdio: 'inherit', windowsHide: true });
    check('Separate backend process, two computers started', await until(() => existsSync(note), 110_000));
    await rest(200);
    const was = JSON.parse(readFileSync(note, 'utf8')) as Machine[], keeper = keeperPid();
    rmSync(note);
    child.kill('SIGKILL');
    await until(() => !alive(child.pid as number));
    await rest(2000);
    check('Backend terminated, both computers and keeper survived', was.every((x) => alive(x.pid as number)) && alive(keeper));
    for (const x of await m.connect({ relay: 18_791 })) { seen.set(x.id, x); if (x.agent) tokens.add(x.agent.token); }
    check('Reconnected to both computers, tokens unchanged', JSON.stringify(was.map((x) => [x.pid, x.agent])) === JSON.stringify(was.map((x) => [seen.get(x.id)?.pid, seen.get(x.id)?.agent])));
    check('Tokens still valid', (await works('pc-1')) && (await works('pc-2')));
  } else if (what === 'keeper') {
    for (const x of await m.connect({ relay: 18_791 })) seen.set(x.id, x);
    for (const id of ['pc-1', 'pc-2']) await m.create({ id, spec, display, image: null });
    await Promise.all(['pc-1', 'pc-2'].map((id) => m.start(id)));
    const was = ['pc-1', 'pc-2'].map((id) => seen.get(id) as Machine), keeper = keeperPid(), t = Date.now();
    process.kill(keeper, 'SIGKILL');
    check('Keeper terminated, both computers exited', await until(() => was.every((x) => !alive(x.pid as number)), 10_000), `${Date.now() - t} ms`);
    check('Backend status: both computers off', await until(() => ['pc-1', 'pc-2'].every((id) => seen.get(id)?.state === 'off')), `${Date.now() - t} ms`);
    await m.start('pc-1');
    check('New keeper restarted both computers', await works('pc-1') && keeperPid() !== keeper);
  } else if (what === 'damaged') {
    const real = readdirSync(images).sort().at(-1) as string;
    const good = JSON.parse(readFileSync(join(images, real, 'image.json'), 'utf8')) as { sha256: Record<string, string> };
    const mine = join(data, 'images-bad'), v = join(mine, 'bad');
    mkdirSync(v, { recursive: true });
    for (const f of ['vmlinuz', 'initrd.img']) copyFileSync(join(images, real, f), join(v, f));
    writeFileSync(join(v, 'base.qcow2'), 'not a disk');
    writeFileSync(join(v, 'image.json'), JSON.stringify({ v: 1, version: 'bad', append: '', sha256: good.sha256 }));
    env.DESKMUSTER_IMAGES = mine;
    m = open();
    await m.connect({ relay: 18_791 });
    const why = async (does: Promise<void>) => does.then(() => 'none', (e: { why: string; message: string }) => { say(`      ${e.message}`); return e.why; });
    check('Checksum mismatch, reported as corrupted image', await why(m.create({ id: 'pc-1', spec, display, image: null })) === 'image');
    const { createHash } = await import('node:crypto');
    writeFileSync(join(v, 'image.json'), JSON.stringify({ v: 1, version: 'bad', append: '', sha256: { ...good.sha256, 'base.qcow2': createHash('sha256').update('not a disk').digest('hex') } }));
    let got = await why(m.create({ id: 'pc-1', spec, display, image: null }));
    if (got === 'none') got = await why(m.start('pc-1'));
    check('Invalid disk with valid checksum, real QEMU error recognized', got === 'image', got);
  }
  for (const id of new Set([...seen.keys(), 'pc-1', 'pc-2'])) await m.remove(id);
  const keeper = keeperPid();
  await m.close();
  check('All computers off, keeper exited', await until(() => !alive(keeper), 5000));
  check('Only logs and checks remain, no tokens', readdirSync(dir).every((f) => ['keeper.log', 'images-seen.json'].includes(f)) && leaks(data).length === 0, [...readdirSync(dir), ...leaks(data)].join());
  say(`QEMU processes: ${(pids().match(/qemu-system/g) ?? []).length}  (may include unrelated processes)`);
}
