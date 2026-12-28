// Check renderer isolation in the packaged Windows app. Run separately with node scripts/apart.mjs.
// The check opens a window, so wait for five minutes of inactivity. Record skipped checks in release/isolation.txt.
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { build } from 'esbuild';

const root = join(import.meta.dirname, '..'), from = join(root, 'release/win-unpacked'), WSL = process.platform === 'linux';
const run = (file, args) => execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], cwd: WSL ? '/mnt/c' : undefined }).trim();
const windows = (path) => WSL ? run('wslpath', ['-w', path]) : path;

export async function apart() {
  // Identify the binary directly because HEAD can change before a rerun.
  const asar = createHash('sha256').update(readFileSync(join(from, 'resources/app.asar'))).digest('hex').slice(0, 16);
  const keep = (text) => { writeFileSync(join(root, 'release/isolation.txt'), `${new Date().toISOString()}，app.asar ${asar}\n${text}\n`); console.log(text); };
  let base;
  try { base = WSL ? run('wslpath', ['-u', run('powershell.exe', ['-NoProfile', '-Command', '[IO.Path]::GetTempPath()'])]) : tmpdir(); } catch { keep('Skipped because Windows is unavailable'); return false; }
  const dir = mkdtempSync(join(base, 'dm-apart-'));
  try {
    cpSync(join(root, 'scripts/idle.ps1'), join(dir, 'idle.ps1'));
    const idle = Number(run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', windows(join(dir, 'idle.ps1'))]));
    if (!(idle >= 300)) { keep(`Skipped after user activity ${Math.round(idle)} seconds ago. Run node scripts/apart.mjs when the computer is idle.`); return false; }
    cpSync(from, join(dir, 'app'), { recursive: true });
    await build({ entryPoints: [join(root, 'tests/windows/apart.ts')], bundle: true, platform: 'node', format: 'esm', target: 'node24', outfile: join(dir, 'apart.mjs'), logLevel: 'warning' });
    mkdirSync(join(dir, 'data'));
    const exe = join(dir, 'app/DeskMuster.exe'), env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', WSLENV: 'ELECTRON_RUN_AS_NODE' };
    const { status, stdout } = spawnSync(exe, [windows(join(dir, 'apart.mjs')), windows(exe), windows(join(dir, 'data'))], { env, encoding: 'utf8', timeout: 120_000, cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] });
    keep(`Packaged Windows app\n${stdout.trim()}\n${status === 0 ? 'Passed' : 'Failed'}`);
    return status === 0;
  } finally {
    if (existsSync(dir) && basename(dir).startsWith('dm-apart-')) rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 });
  }
}
if (process.argv[1] === import.meta.filename) process.exitCode = await apart() ? 0 : 2;
