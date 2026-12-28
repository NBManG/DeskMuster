import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '../hands/index.ts';

export interface Sight { page: Page | null; at: number; sent: number; shot?: string }
const TRAIL = 24;

const names = (dir: string): string[] => { try { return readdirSync(dir).filter((f) => /^\d{6}\.json$/.test(f)).sort(); } catch { return []; } };
const load = (dir: string, name: string): Sight | null => { try { return JSON.parse(readFileSync(join(dir, name), 'utf8')) as Sight; } catch { return null; } };
export const same = (a: Page | null, b: Page | null): boolean => a?.url === b?.url && a?.text === b?.text && JSON.stringify(a?.fields) === JSON.stringify(b?.fields);

export function keep(dir: string, sight: Omit<Sight, 'shot'>, shot: Buffer | null, wipe: (path: string) => void): void {
  const all = names(dir), lastName = all.at(-1), last = lastName ? load(dir, lastName) : null;
  if (!sight.sent && last && same(last.page, sight.page)) return;
  const k = String(Number(lastName?.slice(0, 6) ?? 0) + 1).padStart(6, '0'), file = shot && `${k}.${shot[0] === 0x89 ? 'png' : shot[0] === 0xff ? 'jpg' : 'webp'}`;
  if (file) writeFileSync(join(dir, file), shot);
  writeFileSync(join(dir, `${k}.json`), JSON.stringify({ ...sight, ...(file ? { shot: file } : {}) }));
  const plain = all.filter((n) => load(dir, n)?.sent === 0);
  for (const n of plain.slice(0, Math.max(0, plain.length + 1 - TRAIL))) wipe(join(dir, n));
}
export const sights = (dir: string): Sight[] => names(dir).flatMap((n) => { const s = load(dir, n); return s ? [{ ...s, ...(s.shot ? { shot: join(dir, s.shot) } : {}) }] : []; });

export interface Listed { name: string; size: number }
export interface Changes { lost: string[]; moved: [from: string, to: string][]; added: string[]; changed: string[]; twice: string[]; count: [before: number, after: number]; cut: boolean }
const MOST = 500;
const plain = (name: string) => name.split('/').at(-1) as string;

/** A move must preserve both name and size. Renames cannot be matched reliably. */
export function compare(before: Listed[], after: Listed[]): Changes {
  const now = new Map(after.map((f) => [f.name, f])), was = new Set(before.map((f) => f.name));
  const gone = before.filter((f) => !now.has(f.name)), fresh = after.filter((f) => !was.has(f.name)), moved: [string, string][] = [], lost: string[] = [];
  for (const f of gone) {
    const k = fresh.findIndex((x) => plain(x.name) === plain(f.name) && x.size === f.size);
    if (k < 0) lost.push(f.name); else moved.push([f.name, (fresh.splice(k, 1)[0] as Listed).name]);
  }
  const old = new Set(before.map((f) => `${plain(f.name)}/${f.size}`));
  return {
    lost, moved, added: fresh.map((f) => f.name), changed: before.filter((f) => (now.get(f.name)?.size ?? f.size) !== f.size).map((f) => f.name),
    twice: fresh.filter((f) => old.has(`${plain(f.name)}/${f.size}`)).map((f) => f.name), count: [before.length, after.length], cut: before.length >= MOST || after.length >= MOST,
  };
}
