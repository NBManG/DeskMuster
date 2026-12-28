import { DatabaseSync } from 'node:sqlite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { Rig } from '../fake/start.ts';

vi.mock('react', async original => {
  const react = await original<typeof import('react')>();
  return { ...react, useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read() };
});
let rig: Rig;
beforeAll(() => {
  vi.stubGlobal('window', { deskmuster: {} });
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.stubGlobal('localStorage', { getItem: () => null });
  return () => vi.unstubAllGlobals();
});
afterEach(async () => { vi.restoreAllMocks(); await rig?.end(); });

test('Use released memory for immediate retry', async () => {
  rig = await Rig.make(1);
  await rig.b.close('quit');
  rig.w.total = 40;
  rig.w.others = 35;
  rig.more = { pace: 1 };
  rig.open();
  const pc = rig.b.state.computers[0]!;
  await rig.until(() => pc.state === 'on' && rig.b.state.memory.others === 35);
  rig.w.breakMachine(pc.id, 'failed');
  await rig.until(() => pc.state === 'failed');
  expect(await rig.b.call('start', { computer: pc.id })).toEqual({ ok: true });
  await rig.until(() => pc.state === 'on');
  rig.w.others = 38;
  rig.w.breakMachine(pc.id, 'failed');
  await rig.until(() => pc.state === 'failed');
  expect(await rig.b.call('start', { computer: pc.id })).toEqual({ ok: false, why: 'no-memory' });
});

test('Clear SQLite capacity warnings after writes recover', async () => {
  const { backend, view } = await import('../../src/ui/model.ts');
  const { Foot } = await import('../../src/ui/foot.tsx');
  rig = await Rig.make();
  await rig.until(() => rig.b.state.memory.total > 0);
  const run = DatabaseSync.prototype.exec;
  let full = true;
  vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: DatabaseSync, sql: string) {
    if (sql === 'BEGIN IMMEDIATE') run.call(this, 'PRAGMA max_page_count = ' + (full ? 1 : 10000));
    run.call(this, sql);
  });
  const line = () => {
    backend.set({ state: rig.b.state });
    view.set({ at: { kind: 'all' } });
    return renderToStaticMarkup(createElement(Foot));
  };
  const words = 'Send now.'.repeat(700);
  await rig.tell(words);
  expect(line()).toContain('disk is full');
  full = false;
  await rig.b.call('setSettings', { theme: 'dark' });
  expect(line()).not.toContain('disk is full');
  await rig.crash();
  rig.open();
  expect(rig.b.state.talk.some(m => m.text === words)).toBe(true);
});

test('Clear revision labels while awaiting acceptance', async () => {
  const { backend, view } = await import('../../src/ui/model.ts');
  const { Side } = await import('../../src/ui/side.tsx');
  rig = await Rig.make(1);
  const t = await rig.add('Calculate the totals.', 'Bad totals');
  await rig.until(() => t.state === 'asking');
  backend.set({ state: rig.b.state });
  view.set({ at: { kind: 'task', id: t.id } });
  const html = renderToStaticMarkup(createElement(Side));
  expect(html).toContain(t.files[0]!.name);
  expect(html).not.toContain('Revising');
  expect(html).toContain('Needs your input');
});
