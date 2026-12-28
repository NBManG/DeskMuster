import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The installer records a credential name here. The environment takes precedence. */
export function keyFrom(data: string, env = process.env.DESKMUSTER_KEY_FROM): string | null {
  if (env) return env;
  let name: string;
  try { name = readFileSync(join(data, 'key-from.txt'), 'utf8').replace(/^\uFEFF/, '').trim(); } catch { return null; }
  return /^[\w][\w .:@/-]{0,99}$/.test(name) && !/^sk-/i.test(name) ? name : null;
}
