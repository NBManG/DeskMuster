import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { keyFrom } from '../../src/backend/secrets/from.ts';
import { KEY, Rig } from '../fake/start.ts';

// key
let rig: Rig;
let printed = '';
beforeEach(() => { printed = ''; for (const how of ['log', 'error', 'warn'] as const) vi.spyOn(console, how).mockImplementation((...a: unknown[]) => { printed += `${a.join(' ')}\n`; }); });
afterEach(async () => { await rig?.end(); vi.restoreAllMocks(); });

test('Exclude credentials from state, disk, logs, prompts and arguments', async () => {
  rig = await Rig.make(1);
  const seen: string[] = [];
  rig.b.onUpdate = (u) => seen.push(JSON.stringify(u));
  await rig.key();
  rig.w.provider = 'bad';
  await rig.tell('Thanks');
  await rig.until(() => rig.b.state.trouble?.kind === 'key');
  rig.w.provider = 'ok';
  await rig.b.call('setKey', { provider: 'openai', key: `${KEY} with spaces` });
  await rig.key();
  await rig.crash();
  const files = readdirSync(join(rig.dir, 'data'), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name));
  expect(files.length).toBeGreaterThan(0);
  for (const f of files) expect(readFileSync(f).includes(KEY), f).toBe(false);
  for (const s of [...seen, JSON.stringify(rig.b.state), printed, JSON.stringify(rig.w.asked), JSON.stringify(rig.w.log)]) expect(s.includes(KEY)).toBe(false);
  for (const pid of readdirSync('/proc').filter((p) => /^\d+$/.test(p))) { let line = ''; try { line = readFileSync(`/proc/${pid}/cmdline`, 'utf8'); } catch { /* The process may have exited. */ } expect(line.includes(KEY)).toBe(false); }
  expect(rig.w.secrets.get('openrouter')).toBe(KEY);
  rig.open();
  await rig.tell('Thanks');
  await rig.until(() => rig.b.state.headline?.text === 'You’re welcome.');
});
test('Discard invalid credentials', async () => {
  rig = await Rig.make();
  await rig.b.call('setKey', { provider: 'openrouter', key: 'sk-or-v1-test-bad-demo' });
  await rig.until(() => rig.b.state.providers[0]?.state === 'bad');
  expect(rig.w.secrets.size).toBe(0);
});
test('Reuse trial credentials without copying them', async () => {
  rig = await Rig.make(0, { borrow: () => Promise.resolve(KEY) });
  await rig.until(() => rig.b.state.providers[0]?.state === 'ok');
  expect(rig.b.state.providers[0]?.key).toBe('sk-or-v1-…demo');
  expect(rig.w.secrets.size).toBe(0);
  await rig.tell('Thanks');
  await rig.until(() => rig.b.state.headline?.text === 'You’re welcome.');
});
test('Prefer environment credential names and reject invalid names', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dm-from-')), put = (text: string) => writeFileSync(join(dir, 'key-from.txt'), text);
  expect(keyFrom(dir, '')).toBe(null);
  put('\uFEFFSome-Name\r\n');
  expect(keyFrom(dir, '')).toBe('Some-Name');
  expect(keyFrom(dir, 'Other')).toBe('Other');
  for (const bad of ['', KEY, 'a\nb', "x'; calc", 'x'.repeat(200)]) { put(bad); expect(keyFrom(dir, ''), bad).toBe(null); }
  rmSync(dir, { recursive: true });
});
