import { afterEach, expect, test, vi } from 'vitest';
import { fakeParts } from '../../src/backend/fake/index.ts';
import { Rig } from '../fake/start.ts';

let rig: Rig;
afterEach(async () => { vi.restoreAllMocks(); await rig?.end(); });

test('Preserve direct model choices when adding OpenRouter', async () => {
  rig = await Rig.make();
  await rig.b.call('setKey', { provider: 'openai', key: 'test-good-value' });
  await rig.until(() => rig.b.state.providers.some(p => p.id === 'openai' && p.state === 'ok'));
  expect(rig.b.state.models.boss.startsWith('openrouter:')).toBe(true);
  await rig.b.call('addModel', { provider: 'openai', name: 'gpt-6-sol' });
  const model = 'openai:gpt-6-sol';
  for (const role of ['boss', 'hands'] as const) expect(await rig.b.call('setModel', { role, model })).toEqual({ ok: true });
  const was = { ...rig.b.state.models };
  await rig.key();
  expect(rig.b.state.models).toEqual(was);
  await rig.crash();
  rig.open();
  expect(rig.b.state.choices.boss.some(m => m.id === was.boss)).toBe(true);
});

test('Ignore stale replies for similar credentials', async () => {
  rig = await Rig.make();
  await rig.crash();
  const { relay } = fakeParts(rig.w.url);
  const older = Promise.withResolvers<'ok'>();
  vi.spyOn(relay, 'check').mockReturnValueOnce(older.promise);
  rig.more = { relay };
  rig.open();
  const provider = 'openrouter', latest = 'test-good-new-1234';
  await rig.b.call('setKey', { provider, key: 'test-good-old-1234' });
  await rig.b.call('setKey', { provider, key: latest });
  await rig.until(() => rig.w.secrets.get(provider) === latest);
  older.resolve('ok');
  await new Promise(ok => setTimeout(ok, 150));
  expect(rig.w.secrets.get(provider) === latest).toBe(true);
});

test('Prevent double creation before memory sampling', async () => {
  rig = await Rig.make();
  await rig.key();
  await rig.crash();
  rig.w.total = 40;
  rig.w.others = 35;
  const { machines } = fakeParts(rig.w.url);
  const connect = machines.connect.bind(machines);
  const ready = Promise.withResolvers<void>();
  machines.connect = async to => { await ready.promise; return connect(to); };
  rig.more = { machines };
  rig.open();
  const request = { name: 'Office 1', flag: 'teal' as const, count: 1, spec: { cores: 2, memory: 3, disk: 40, apps: [] }, image: null };
  await rig.b.call('createComputers', request);
  await rig.b.call('createComputers', request);
  ready.resolve();
  await new Promise(ok => setTimeout(ok, 350));
  expect([...rig.w.machines.values()].filter(c => c.state === 'on')).toHaveLength(1);
});

test('Wait for memory readings after restart', async () => {
  rig = await Rig.make(2);
  await rig.b.close('quit');
  rig.w.total = 40;
  rig.w.others = 35;
  const { machines } = fakeParts(rig.w.url);
  vi.spyOn(machines, 'memory').mockRejectedValueOnce(new Error('timeout'));
  rig.more = { machines };
  rig.open();
  await new Promise(ok => setTimeout(ok, 400));
  expect([...rig.w.machines.values()].filter(c => c.state === 'on')).toHaveLength(1);
});

test('Send selected files after a backend restart', async () => {
  rig = await Rig.make(1);
  const file = rig.file('Client List.xlsx');
  await rig.crash();
  rig.open();
  expect(await rig.tell('20 visiting clients', { files: [file] })).toEqual({ ok: true });
});

test('Deliver notes after a pending question is answered', async () => {
  rig = await Rig.make(1);
  rig.w.speed = 20;
  const t = await rig.add('Draft a note for our contact.', 'Contact question');
  await rig.until(rig.is('Contact question', 'asking'));
  await rig.tell('Update Contact question: Use a bold heading');
  await rig.until(() => !rig.b.state.thinking);
  expect(rig.w.log.some(l => l.startsWith('hint '))).toBe(false);
  await rig.b.call('answer', { task: t.id, text: 'Use Jordan' });
  await rig.until(rig.is('Contact question', 'done'));
  const sent = rig.w.log.filter((x) => /^(hint|answer|resume)/.test(x));
  const review = JSON.stringify(rig.w.asked.filter((q) => q.tools[0]?.function.name === 'verdict').at(-1)?.messages).includes('Use a bold heading');
  expect(review).toBe(true);
  expect(sent.join()).toContain('Use a bold heading');
});
