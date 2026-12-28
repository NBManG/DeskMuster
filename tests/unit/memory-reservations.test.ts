import { afterEach, expect, test, vi } from 'vitest';
import { change, make, tell } from '../fake/say.ts';
import { Rig } from '../fake/start.ts';

let rig: Rig;
afterEach(async () => { vi.restoreAllMocks(); await rig.end(); });

const OK = { ok: true }, FULL = { ok: false, why: 'no-memory' };
const pc = (k: number) => rig.b.state.computers[k]!;
const start = (k: number) => rig.b.call('start', { computer: pc(k).id });
const create = (count = 1, memory = 3) => rig.b.call('createComputers', { name: 'New computer', flag: 'moss', count, spec: { cores: 2, memory, disk: 40, apps: [] }, image: null });
const offs = () => rig.w.log.filter((l) => l.startsWith('off ')).length;
async function tight(count: number, left: number) {
  rig = await Rig.make(count, { pace: 5 });
  rig.w.others = rig.w.total - 4 * count - left;
  await rig.until(() => rig.b.state.memory.others === rig.w.others, 5000);
}
async function closed(k: number) { const n = offs(); expect(await rig.b.call('shutDown', { computer: pc(k).id })).toEqual(OK); await rig.until(() => offs() > n); await new Promise((ok) => setTimeout(ok, 30)); }

test('Restart immediately after shutdown', async () => {
  await tight(1, 2);
  await closed(0);
  expect(await start(0)).toEqual(OK);
  await rig.until(() => pc(0).state === 'on');
});
test('Create immediately after shutdown', async () => {
  await tight(1, 1);
  await closed(0);
  expect(await create()).toEqual(OK);
  await rig.until(() => pc(1).state === 'on');
});
test('Wait for memory after deletion', async () => {
  await tight(1, 1);
  expect(await rig.b.call('remove', { computer: pc(0).id })).toEqual(OK);
  expect(await create()).toEqual(OK);
  await rig.until(() => pc(0)?.state === 'on');
});
test('Wait for another computer to release memory', async () => {
  await tight(2, 1);
  await closed(1);
  rig.w.others += 4;
  await rig.until(() => rig.b.state.memory.others === rig.w.others, 5000);
  expect(await start(1)).toEqual(FULL);
  expect(await rig.b.call('shutDown', { computer: pc(0).id })).toEqual(OK);
  expect(await start(1)).toEqual(OK);
  await rig.until(() => pc(1).state === 'on');
});
test('Retry immediately after an unexpected stop', async () => {
  await tight(1, 2);
  rig.w.breakMachine(pc(0).id, 'failed');
  await rig.until(() => pc(0).state === 'failed');
  expect(await start(0)).toEqual(OK);
  await rig.until(() => pc(0).state === 'on');
});
test('Retry after freeing memory', async () => {
  await tight(1, 2);
  await closed(0);
  rig.w.others = rig.w.total - 3;
  expect(await start(0)).toEqual(FULL);
  expect(await create(1, 4)).toEqual(FULL);
  rig.w.others = rig.w.total - 5;
  expect(await start(0)).toEqual(OK);
});
test('Reserve the last slot for one of two requests', async () => {
  await tight(2, 1);
  await closed(0); await closed(1);
  rig.w.others = rig.w.total - 5;
  expect((await Promise.all([start(0), start(1)])).sort((a, b) => Number(b.ok) - Number(a.ok))).toEqual([OK, FULL]);
  expect(await create(1, 2)).toEqual(FULL);
  await rig.until(() => rig.b.state.computers.some((c) => c.state === 'on'));
  expect(rig.b.state.computers.map((c) => c.state).sort()).toEqual(['off', 'on']);
});
test('Coalesce repeated starts without warnings', async () => {
  await tight(1, 2);
  await closed(0);
  expect(await Promise.all([start(0), start(0)])).toEqual([OK, OK]);
  await rig.until(() => pc(0).state === 'on');
  expect(rig.w.log.filter((l) => l.startsWith('boot '))).toHaveLength(2);
});
test.each(['timeout', 'failure'])('Report unavailable readings when the keeper returns %s', async (how) => {
  let bad = false;
  const { fakeParts } = await import('../../src/backend/fake/index.ts');
  rig = await Rig.make(1, { pace: 5 });
  await rig.crash();
  const { machines } = fakeParts(rig.w.url), real = machines.memory;
  machines.memory = () => !bad ? real() : how === 'failure' ? Promise.reject(new Error('offline')) : new Promise(() => {});
  rig.more = { pace: 5, machines };
  rig.open();
  await new Promise((ok) => setTimeout(ok, 300));
  await rig.until(() => pc(0)?.state === 'on');
  await closed(0);
  bad = true;
  const began = Date.now();
  expect(await start(0)).toEqual({ ok: false, why: 'no-measure' });
  expect(await create()).toEqual({ ok: false, why: 'no-measure' });
  expect(Date.now() - began).toBeLessThan(4000);
  expect(await tell(rig, [], 'Start', [{ power: [{ computer: pc(0).name, do: 'start' }] }])).toBe('OK, I’ll get started. I couldn’t check how much memory was free, so I didn’t start Office 1. Try again in a bit by selecting Start in All computers.');
  bad = false;
  expect(await start(0)).toEqual(OK);
}, 20_000);
test('Use current memory for captain requests after shutdown', async () => {
  await tight(1, 1);
  await closed(0);
  const asked: string[] = [];
  expect(await tell(rig, asked, 'Start', [{ power: [{ computer: 'Office 1', do: 'start' }] }])).toBe('OK, I’ll get started.');
  await rig.until(() => pc(0).state === 'on');
  await closed(0);
  await tell(rig, asked, 'Create another computer', [{ computers: [{ count: 1, cores: 2, memory: 4, disk: 40, name: 'New computer' }] }]);
  expect(asked).toHaveLength(1);
  await rig.until(() => pc(1).state === 'on');
});
test('Start recently stopped computers for assigned work', async () => {
  await tight(1, 1);
  await closed(0);
  await tell(rig, [], 'Draft a holiday notice', [{ tasks: [make('a', 'Draft holiday notice', 'Holiday notice.docx', 'Draft holiday notice')] }]);
  await rig.until(rig.is('Draft holiday notice', 'done'));
  await closed(0);
  const t = await rig.add('Ask me before preparing Gamma', 'Gamma');
  await rig.until(rig.is('Gamma', 'asking'));
  await tell(rig, [], 'Assign Gamma to Office 1', [{ changes: [change(t.id, 'assign', '', 'Office 1')] }]);
  await rig.until(() => pc(0).state !== 'starting' && !pc(0).task);
  if (pc(0).state === 'on') await closed(0);
  await rig.b.call('answer', { task: t.id, text: 'Morgan' });
  await rig.until(rig.is('Gamma', 'done'));
}, 15_000);
test.each(['timeout', 'failure'])('Avoid double reservations after a %s reading', async (how) => {
  let bad = false;
  const { fakeParts } = await import('../../src/backend/fake/index.ts');
  rig = await Rig.make(1, { pace: 5 }); await rig.crash();
  const { machines } = fakeParts(rig.w.url), real = machines.memory;
  machines.memory = () => !bad ? real() : how === 'failure' ? Promise.reject(new Error('offline')) : new Promise(() => {});
  rig.more = { pace: 5, machines }; rig.open();
  await new Promise((ok) => setTimeout(ok, 300));
  await rig.until(() => pc(0)?.state === 'on');
  await closed(0);
  expect(await start(0)).toEqual(OK);
  bad = true;
  await rig.until(() => pc(0).state === 'on');
  await new Promise((ok) => setTimeout(ok, 1300));
  bad = false;
  rig.w.others++;
  await rig.until(() => rig.b.state.memory.others === rig.w.others, 5000);
}, 15_000);
