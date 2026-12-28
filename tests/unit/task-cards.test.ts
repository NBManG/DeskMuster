import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { recent } from '../../src/backend/real/book.ts';
import { explain, textIn } from '../../src/text/index.ts';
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

test('Explain attachment failures and missing objects in English', () => {
  const en = textIn('en');
  expect(explain(en, { tooBig: ['A.mov'] })).toBe('“A.mov” is over 200 MB and can’t be attached.');
  expect(explain(en, { tooBig: ['report.zip', 'photo.png'], also: 'folder' })).toMatch(/^“report.zip” and “photo.png” are over 200 MB and can’t be attached. Folders can’t be attached/);
  expect(explain(en, 'bad-name')).toContain('Give the file a short, simple name');
  expect(explain(en, 'unreadable')).toContain('read');
  for (const key of ['no-computer', 'no-model', 'no-provider', 'no-file'] as const) {
    expect(explain(en, key).toLowerCase()).toContain('can’t find that ' + key.slice(3));
  }
});

test('Explain how to reconnect to a compatible backend', async () => {
  const { backend } = await import('../../src/ui/model.ts');
  const { App } = await import('../../src/ui/app.tsx');
  backend.set({ state: null, link: 'incompatible' });
  try {
    window.deskmuster.language = 'en';
    expect(renderToStaticMarkup(createElement(App))).toContain('system tray and select Quit');
  } finally { window.deskmuster.language = 'zh'; backend.set({ link: 'up' }); }
});

test('Identify the model to replace in settings', async () => {
  const { backend } = await import('../../src/ui/model.ts');
  const { Foot } = await import('../../src/ui/foot.tsx');
  const { Settings } = await import('../../src/ui/settings.tsx');
  rig = await Rig.make(1);
  const { state } = rig.b;
  backend.set({ state: { ...state, models: { ...state.models, hands: 'retired' }, trouble: { kind: 'model', role: 'hands' } } });
  expect(renderToStaticMarkup(createElement(Foot))).toContain('The computer use model is no longer available');
  expect(renderToStaticMarkup(createElement(Settings))).toContain('Computer use, Choose a model');
});

test('Prevent approval from another selected computer', async () => {
  const { view, backend, openTask } = await import('../../src/ui/model.ts');
  const { Foot } = await import('../../src/ui/foot.tsx');
  rig = await Rig.make(2);
  const task = await rig.add('Prepare Send email', 'Send email');
  await rig.until(rig.is('Send email', 'asking'));
  const at = { kind: 'computer', id: task.computer! } as const;
  const other = rig.b.state.computers.find(c => c.id !== task.computer)!;
  backend.set({ state: rig.b.state });
  view.set({ at, to: other.id });
  expect(renderToStaticMarkup(createElement(Foot))).toContain('Assign to, ' + other.name);
  await rig.tell('Allow', { to: other.id, task: openTask(rig.b.state, at)! });
  expect(rig.w.log.some(l => l.startsWith('answer ') && l.includes('"allow":true'))).toBe(false);
});

test('Limit message and conversation size and suggest attachments', async () => {
  rig = await Rig.make(1);
  expect(await rig.tell('x'.repeat(50_001))).toEqual({ ok: false, why: 'too-long' });
  const one = { id: 'm', from: 'user' as const, text: 'a'.repeat(49_999), to: null, asks: null };
  expect(recent(Array.from({ length: 200 }, () => one)).length).toBe(40);
  expect(recent(Array.from({ length: 2100 }, () => ({ ...one, text: 'x' }))).length).toBe(2000);
});

test('Match recurring costs across views and show duration once', async () => {
  const { backend } = await import('../../src/ui/model.ts');
  const { Card } = await import('../../src/ui/card.tsx');
  const { TaskUsed } = await import('../../src/ui/usage.tsx');
  rig = await Rig.make(1, { supervise: false });
  await rig.tell('Keep going: Long run');
  await rig.until(() => !!rig.task('Long run')?.steady?.did);
  await rig.tell('Stop');
  await rig.until(rig.is('Long run', 'done'));
  const task = structuredClone(rig.task('Long run')!), steady = { ...task.steady!, far: '', usd: 0 };
  const spent = { in: 1000, out: 100, usd: .00197, about: true };
  const show = (t: typeof task) => {
    backend.set({ state: { ...rig.b.state, spent: { [t.id]: spent } } as typeof rig.b.state });
    return [renderToStaticMarkup(createElement(Card, { task: t, replies: [] })), renderToStaticMarkup(createElement(TaskUsed, { task: t }))] as const;
  };
  const [card, side] = show({ ...task, steady });
  expect([...card.matchAll(/\d+ actions|\d+ actions/g)]).toHaveLength(1);
  expect(card).not.toContain('<time');
  for (const html of [card, side]) expect(html).toContain('about &lt;$0.01');
  const [far] = show({ ...task, steady: { ...steady, far: 'Reached level 3' } });
  expect(far).toContain('Reached level 3');
  expect([...far.matchAll(/\d+ actions/g)]).toHaveLength(1);
  expect(far).toContain('<time');
});

test('Match icons for partial and completed work across cards and sidebar', async () => {
  const { backend } = await import('../../src/ui/model.ts');
  const { Card } = await import('../../src/ui/card.tsx');
  const { Mark } = await import('../../src/ui/side.tsx');
  rig = await Rig.make(1, { supervise: false });
  await rig.tell('Pay water bill');
  await rig.until(rig.is('Pay water bill', 'asking'));
  const id = rig.task('Pay water bill')!.id;
  await rig.tell('Don’t allow', { task: id });
  await rig.until(rig.is('Pay water bill', 'done'));
  backend.set({ state: rig.b.state });
  const icon = (html: string) => /<svg[^>]*>.*?<\/svg>/s.exec(html)?.[0].replace(/^<svg[^>]*>/, '');
  const task = rig.task('Pay water bill')!, left = icon(renderToStaticMarkup(createElement(Mark, { task })));
  expect(left).toBeTruthy();
  expect(left).toBe(icon(renderToStaticMarkup(createElement(Card, { task, replies: [] }))));
  const plain = { ...task, steps: [], result: { ...task.result!, omitted: undefined } } as unknown as typeof task;
  expect(icon(renderToStaticMarkup(createElement(Mark, { task: plain })))).not.toBe(left);
});
