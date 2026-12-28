import * as zh from './words-zh.ts';
// Pass the QEMU directory to Node 24 on Windows. These cases cover Chinese user and folder names.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, closeSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import { drive } from '../../src/keeper/own.ts';
import { source } from '../../src/keeper/source.ts';

assert.equal(process.platform, 'win32');
if (process.argv[3] === 'leave') {
  const abandoned = await source(process.argv[2]!, new AbortController().signal, () => {});
  writeSync(1, abandoned.path);
  process.exit(0);
}
const top = mkdtempSync(join(tmpdir(), 'dm-path-')), qemu = join(top, zh.userFolder, 'qemu'), disk = join(top, 'blank.qcow2');
const cwd = join(top, zh.userFolder, 'machines', 'pc');
const options = { cwd, windowsHide: true, timeout: 5000 };

async function probe(path: string, install = false) {
  const parts = install ? [
    '-L', relative(cwd, join(qemu, 'share')), '-bios', 'probe.bin',
    '-kernel', relative(cwd, join(top, zh.userFolder, 'images', 'kernel')),
    '-drive', 'file=' + relative(cwd, join(top, zh.userFolder, 'images', 'base.qcow2')) + ',format=qcow2,if=none,id=base,snapshot=on',
  ] : [];
  const child = spawn(join(qemu, 'qemu-system-x86_64.exe'), [
    '-nodefaults', '-display', 'none', '-S', '-machine', install ? 'q35' : 'none', '-accel', 'tcg', '-qmp', 'stdio', ...parts,
    ...drive('original', 'qcow2', relative(cwd, path)).slice(0, 2),
  ], { ...options, env: { ...process.env, TMP: '.', TEMP: '.', TMPDIR: '.' } });
  let log = '', quit = false;
  child.stderr.setEncoding('utf8').on('data', (text: string) => { log += text; });
  child.stdin.on('error', () => {});
  createInterface({ input: child.stdout }).on('line', line => {
    if (line.includes('"QMP"')) child.stdin.write('{"execute":"qmp_capabilities"}\n');
    if (!quit && line.includes('"return"')) { quit = true; child.stdin.write('{"execute":"quit"}\n'); }
  });
  const code = await new Promise<number | null>((ok, no) => child.once('error', no).once('close', ok));
  assert.equal(code, 0, log.replaceAll(top, '<temp>'));
  assert(quit);
}

try {
  mkdirSync(cwd, { recursive: true });
  const elevated = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)'], options);
  console.log('Administrator:', elevated.toString().trim());
  cpSync(process.argv[2]!, qemu, { recursive: true });
  execFileSync(join(qemu, 'qemu-img.exe'), ['create', '-q', '-f', 'qcow2', disk, '4M'], options);
  const images = join(top, zh.userFolder, 'images');
  mkdirSync(images);
  copyFileSync(disk, join(images, 'base.qcow2'));
  copyFileSync(join(qemu, 'share', 'bios-256k.bin'), join(qemu, 'share', 'probe.bin'));
  writeFileSync(join(images, 'kernel'), Buffer.alloc(8192));
  const names = ['plain.qcow2', zh.diskName, zh.subfolder, 'with spaces.qcow2', 'price,2.qcow2',
    'かばん.qcow2', 'desk😀.qcow2', 'verylong/'.repeat(32) + 'disk.qcow2'];
  const temp = join(top, zh.userFolder, zh.temporary);
  mkdirSync(temp);
  process.env.TEMP = process.env.TMP = temp;
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    'if ([IO.Path]::GetTempPath().TrimEnd([char]92) -cne $env:TEMP) { exit 1 }'], options);
  console.log('PowerShell TEMP uses a Chinese user name and directory');
  const failed = [];
  for (const name of names) {
    const original = join(top, name);
    mkdirSync(dirname(original), { recursive: true });
    copyFileSync(disk, original);
    try {
      const stop = new AbortController();
      const src = await source(original, stop.signal, () => {});
      try {
        const before = statSync(original, { bigint: true }), now = statSync(src.path, { bigint: true });
        assert.equal(before.nlink, 1n);
        assert.equal(before.dev, now.dev);
        assert.equal(before.ino, now.ino);
        stop.abort();
        assert.throws(() => renameSync(original, original + '.moved'));
        assert.throws(() => { closeSync(openSync(original, 'r+')); });
        await probe(src.path);
        if (name === zh.diskName) await probe(src.path, true);
        await src.verify();
      } finally { await src.release(); }
      if (src.path.startsWith('\\\\?\\dm-image-')) assert(!existsSync(src.path));
      assert(readFileSync(original).equals(readFileSync(disk)));
      console.log('ok', name);
    } catch (e) {
      failed.push(name);
      console.error('failed', name, (e as Error).message.replaceAll(top, '<temp>'));
    }
  }
  assert.deepEqual(failed, []);
  const original = join(top, zh.diskName);
  const writer = openSync(original, 'r+');
  try {
    await assert.rejects(source(original, new AbortController().signal, () => {}), { issue: 'busy' });
  } finally { closeSync(writer); }
  const alias = execFileSync(process.execPath, [import.meta.filename, original, 'leave'], { ...options, timeout: 20_000 }).toString();
  assert(alias.startsWith('\\\\?\\dm-image-'));
  for (let n = 0; existsSync(alias) && n < 50; n++) await new Promise(ok => setTimeout(ok, 100));
  assert(!existsSync(alias));
  closeSync(openSync(original, 'r+'));
  console.log('ok busy, abandoned');
} finally { rmSync(top, { recursive: true, force: true, maxRetries: 5 }); }
