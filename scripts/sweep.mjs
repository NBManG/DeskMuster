// Match test processes by executable path and start time.
// Windows reuses PIDs. Following a parent PID or killing a process tree can stop an unrelated backend.
// Exclude the installed copy before enumerating processes.
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { win32 } from 'node:path';

export function allowed(folder, local) {
  if (!local || !win32.isAbsolute(local)) throw new Error('Refusing cleanup without an absolute LOCALAPPDATA path');
  if (!folder || !/^[a-z]:[\\/]/i.test(folder)) throw new Error(`Expected an absolute directory path, got ${folder}`);
  const at = win32.resolve(folder), his = win32.resolve(local, 'Programs', 'DeskMuster'), under = (a, b) => `${a}\\`.toLowerCase().startsWith(`${b.replace(/\\$/, '')}\\`.toLowerCase());
  if (under(at, his) || under(his, at)) throw new Error(`Refusing cleanup because this path overlaps the installed copy of DeskMuster: ${at}`);
  return at;
}

const quote = (text) => `'${text.replaceAll("'", "''")}'`;
function ask(kill, folder, since, { windows = false, type = '', pid = 0 } = {}) {
  const local = process.env.LOCALAPPDATA ?? '', real = realpathSync.native(folder);
  allowed(folder, local);
  const at = allowed(real, local);
  if (!Number.isFinite(since) || since <= 0) throw new Error('Provide the test start time in milliseconds');
  // Hold the process handle while rechecking its path and start time so the PID cannot be reused.
  const code = `$ProgressPreference='SilentlyContinue'; $at=${quote(`${at}\\`)}; $from=[DateTimeOffset]::FromUnixTimeMilliseconds(${Math.floor(since)}).UtcDateTime
foreach ($c in @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($at, 'OrdinalIgnoreCase') -and $_.ProcessId -ne ${process.pid} })) {
  $type = if ($c.CommandLine -match '--type=([\\w-]+)') { $matches[1] } else { '' }
  ${pid ? `if ($c.ProcessId -ne ${Number(pid)}) { continue }` : ''}
  ${type ? `if ($type -ne ${quote(type)}) { continue }` : ''}
  ${windows ? "if (-not $c.CommandLine -or $c.CommandLine -match '\\.mjs' -or $c.Name -notin 'DeskMuster.exe', 'electron.exe') { continue }" : ''}
  try {
    $p = [Diagnostics.Process]::GetProcessById($c.ProcessId); [void]$p.Handle
    if ($p.StartTime.ToUniversalTime() -lt $from -or -not $p.MainModule.FileName.StartsWith($at, 'OrdinalIgnoreCase')) { continue }
    ${kill ? '$p.Kill(); [void]$p.WaitForExit(5000)' : ''}
    "$($c.ProcessId) $($c.Name) $type"
  } catch { }
}`;
  const said = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(code, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  return said.split(/\r?\n/).filter(Boolean).map((line) => { const [id, name, kind] = line.split(' '); return { pid: Number(id), name, type: kind ?? '' }; });
}
/** Record Date.now() before launch. Even a specific PID must pass the path and time checks. */
export const find = (folder, since, which) => ask(false, folder, since, which);
/** Return only the processes we stopped. Always skip the caller. */
export const sweep = (folder, since, which) => ask(true, folder, since, which);
