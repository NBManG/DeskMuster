import { spawn } from 'node:child_process';
import { closeSync, openSync, statSync } from 'node:fs';

declare const __DM_PUBLIC__: boolean;

export function childEnvironment(parent: NodeJS.ProcessEnv, supplied: Record<string, string>, production: boolean) {
  const env = { ...parent };
  // Windows may pass differently cased names. Only forward the paths chosen by the parent app.
  for (const name of Object.keys(env)) {
    if (/^NODE_OPTIONS$/i.test(name) || (production && /^DESKMUSTER_/i.test(name))) delete env[name];
  }
  return { ...env, ...supplied, ELECTRON_RUN_AS_NODE: '1' };
}

/** An intermediate process launches the executable in Node mode and exits, detaching it from our process tree. */
export function launch(script: string, log: string, more: Record<string, string>): void {
  const big = (() => { try { return statSync(log).size > 1_000_000; } catch { return false; } })();
  let out: number | 'ignore' = 'ignore';
  try { out = openSync(log, big ? 'w' : 'a', 0o600); } catch { /* Start even if logging fails. */ }
  const env = childEnvironment(process.env, more, typeof __DM_PUBLIC__ !== 'undefined' && __DM_PUBLIC__);
  const child = spawn(process.execPath, [script, '--launch'], { detached: true, windowsHide: true, stdio: ['ignore', out, out], env });
  child.on('error', () => {});
  child.unref();
  if (out !== 'ignore') closeSync(out);
}

/** Call at startup so the intermediate process can exit after spawning the worker. */
export function passOn(): void {
  if (!process.argv.includes('--launch')) return;
  spawn(process.execPath, [process.argv[1] as string], { detached: true, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'] }).unref();
  process.exit(0);
}

export function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}
