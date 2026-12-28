import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import type { State } from '../../src/contract/index.ts';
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
afterEach(async () => { await rig?.end(); });

test('List controlled computers and prompt to save on quit', async () => {
  const { backend, view } = await import('../../src/ui/model.ts');
  const { Quit } = await import('../../src/ui/quit.tsx');
  const computers = [{ control: 'you', name: 'Office 1' }, { control: 'ai', name: 'Office 2' }, { control: 'you', name: 'Design' }];
  backend.set({ state: { tasks: [], computers, settings: { language: 'en' } } as unknown as State });
  view.set({ quitting: true });
  const html = renderToStaticMarkup(createElement(Quit));
  expect(html).toContain('Office 1');
  expect(html).toContain('Design');
  expect(html).not.toContain('Office 2');
  expect(html).toContain('Save anything');
});

test('Open results after deleting the last computer', async () => {
  const { stageOf } = await import('../../src/ui/model.ts');
  rig = await Rig.make(1);
  const task = await rig.add('Draft a notice.', 'Notice');
  await rig.until(rig.is('Notice', 'done'));
  expect(await rig.b.call('remove', { computer: rig.b.state.computers[0]!.id })).toEqual({ ok: true });
  expect(task.files.length).toBeGreaterThan(0);
  expect([stageOf(rig.b.state, { kind: 'results' }), stageOf(rig.b.state, { kind: 'task', id: task.id })])
    .toEqual(['results', 'result:' + task.id]);
});
