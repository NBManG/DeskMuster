import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Door } from '../../src/backend/door.ts';
import { fakeParts } from '../../src/backend/fake/index.ts';
import { Book } from '../../src/backend/real/book.ts';
import { Store } from '../../src/backend/real/store.ts';
import { world, type World } from '../fake/world.ts';

let dir: string, data: string, w: World | null = null, door: Door | null = null;
beforeEach(() => { vi.stubEnv('DESKMUSTER_LANGUAGE', 'en'); vi.spyOn(console, 'error').mockImplementation(() => {}); dir = mkdtempSync(join(tmpdir(), 'dm-door-')); data = join(dir, 'data'); mkdirSync(data); });
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await door?.close('signal'); door = null; w?.close(); w = null; rmSync(dir, { recursive: true, force: true }); });

const db = () => join(data, 'deskmuster.db');
const kept = () => { const s = new Store(data); s.save(new Map<string, unknown>([['talk', [{ id: 'm-1', from: 'user', text: 'Earlier message', at: 1, to: null, asks: null }]], ['misc', { ids: 7 }]])); s.close(); };
const broken = () => readdirSync(data).filter((f) => f.includes('.broken-'));
const open = async (every = 30) => { w = await world(join(dir, 'world')); door = new Door(data, () => ({ data, ...fakeParts((w as World).url, data) }), every); const said: string[] = []; door.onUpdate = (u) => { if (u.headline) said.push(u.headline.text); }; door.run(); return said; };

test('Retry locked history in place', async () => {
  kept();
  const other = new DatabaseSync(db());
  other.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN IMMEDIATE; CREATE TABLE x (a)');
  const said = await open();
  expect(door?.state.headline?.text).toContain('Another program');
  expect(door?.call('tell', { text: 'Hello', to: null, task: null, files: [] })).toEqual({ ok: false, why: 'not-now' });
  await expect.poll(() => said.length).toBeGreaterThan(1);
  expect(new Set(said).size).toBe(said.length);
  other.exec('ROLLBACK'); other.close();
  await expect.poll(() => door?.state.talk.map((m) => m.text)).toEqual(['Earlier message']);
  expect(broken()).toEqual([]);
});

test('Preserve newer history and request an upgrade', async () => {
  kept();
  const other = new DatabaseSync(db()); other.exec('PRAGMA user_version = 2; PRAGMA journal_mode = DELETE'); other.close();
  const before = readFileSync(db());
  await open();
  expect(door?.state.headline?.text).toContain('newer version of DeskMuster');
  expect(readFileSync(db()).equals(before)).toBe(true);
  expect(broken()).toEqual([]);
});

test('Quarantine corrupt history and avoid reusing IDs', async () => {
  writeFileSync(db(), 'invalid database'.repeat(1000));
  for (const d of ['machines/pc-12', 'machines/other', 'tasks/t-9', 'media/t-14']) mkdirSync(join(data, d), { recursive: true });
  writeFileSync(join(data, 'ledger.jsonl'), '{"reserve":"a","usd":1,"task":"t-31"}\n{"reserve":"b","usd":1,"task":"boss/c-40"}\nbad line\n');
  const book = new Book(data);
  expect(broken().length).toBe(1);
  expect(book.broken).not.toBe(null);
  expect(book.id('pc')).toBe('pc-41');
  book.close();
  const again = new Book(data);
  expect(again.broken).toContain('.broken-');
  again.save(); again.close();
  const third = new Book(data);
  expect(third.broken).toBe(null);
  third.close();
});

test('Show the old history path after the window opens', async () => {
  writeFileSync(db(), 'invalid database'.repeat(1000));
  const said = await open();
  door?.display({ width: 2560, height: 1440 });
  await expect.poll(() => said.filter((x) => x.includes('old records') && x.includes(data)).length, { timeout: 3000 }).toBeGreaterThan(1);
});

test('Report transient startup errors and retry', async () => {
  w = await world(join(dir, 'world'));
  let n = 0;
  door = new Door(data, () => { if (++n < 3) throw new Error('read error'); return { data, ...fakeParts((w as World).url, data) }; }, 20);
  door.run();
  expect(door.state.headline?.text).toContain('can’t be opened right now');
  await expect.poll(() => n).toBe(3);
  await expect.poll(() => door?.state.headline).toBe(null);
});
