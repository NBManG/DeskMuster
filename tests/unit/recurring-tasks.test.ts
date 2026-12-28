import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { untilTold } from '../../src/backend/boss/boss.ts';
import { ADDED } from '../../src/backend/real/words.ts';
import type { Used } from '../../src/backend/relay/index.ts';
import { Rig } from '../fake/start.ts';

let rig: Rig;
afterEach(async () => { await rig?.end(); });
const texts = () => rig.b.state.talk.map((m) => m.text);
const starts = () => rig.w.log.filter((l) => l.startsWith('start '));
const orders: { id: string; text: string; previous: unknown; steady?: boolean }[] = [];
const hints: string[] = [];
let tidied = 0;
function spy(): void {
  const { start, hint, tidy } = rig.hands;
  rig.hands.start = (a, job) => { orders.push(job); return start(a, job); };
  rig.hands.hint = (a, id, text) => { hints.push(text); return hint(a, id, text); };
  rig.hands.tidy = (a) => { tidied += 1; return tidy(a); };
}
async function make(count = 1, pace = 20): Promise<void> { rig = await Rig.make(count, { pace }); orders.length = hints.length = 0; tidied = 0; spy(); }
const spend = (usd: number, calls = 10) => { const used = rig.relay.used.bind(rig.relay); rig.relay.used = (h): Used => h.startsWith('t-') ? { ...used(h), usd, calls } : used(h); };

test('Continue rounds on the same desktop without ordinary review', async () => {
  await make();
  await rig.tell('Keep going: Run levels');
  await rig.until(() => starts().length >= 4);
  const t = rig.task('Run levels');
  expect(t?.state).toBe('working');
  expect(t?.steady).toMatchObject({ until: 'I say stop', stopAt: 5 });
  expect(tidied).toBe(1);
  expect(orders[0]?.text).toContain(`Run levels\n\n${ADDED}\n\nOngoing task. Stop condition: I say stop.`);
  expect(orders[2]?.text).toMatch(/Completed rounds: 2.*continue from the current state.*\nPrevious progress: Completed \d+ runs/);
  expect(orders.every((o) => o.previous === null)).toBe(true);
  expect(orders.every((o) => o.steady === true)).toBe(true);
  expect(rig.w.asked.some((a) => a.tools[0]?.function.name === 'verdict')).toBe(false);
  expect(texts().join('\n')).toContain('will run until you say stop. I’ll pause and ask at $5. You can change the limit anytime.');
  expect(texts().join()).not.toMatch(/unfinished|sent it back|checked/);
});
test('Keep ordinary tasks distinct from recurring work', async () => {
  await make();
  await rig.tell('Handle: Capture errors while paging');
  await rig.until(() => orders.length > 0);
  expect(orders.every((o) => !('steady' in o))).toBe(true);
});
test.each(['button', 'chat'])('Summarize duration, rounds and final frame on %s', async (how) => {
  await make();
  await rig.tell('Keep going: Long run');
  await rig.until(() => (rig.w.page?.text.length ?? 0) > 0 && rig.is('Long run', 'working')());
  await rig.until(() => !!rig.task('Long run')?.steady?.looked);
  const { id = '' } = rig.task('Long run') ?? {};
  if (how === 'button') await rig.b.call('cancel', { task: id }); else await rig.tell('Stop running levels');
  await rig.until(rig.is('Long run', 'done'));
  const t = rig.task('Long run');
  expect(t?.result?.summary).toMatch(/^Ran for less than a minute. Last activity was “Completed \d+ runs”$/);
  expect(t?.result?.preview).toMatch(/screen\.png$/);
  expect(existsSync(join(rig.dir, 'data', 'media', t?.result?.preview ?? ''))).toBe(true);
  expect(texts().join('\n')).toMatch(/“Long run” stopped. Ran for less than/);
  expect(texts().join('\n')).not.toMatch(/canceled|checked/);
  await rig.until(() => rig.b.state.computers[0]?.task === null);
  const n = starts().length;
  await rig.tell('Prepare Alpha');
  await rig.until(rig.is('Alpha', 'done'));
  expect(starts()).toHaveLength(n + 1);
});
test('Stop after exactly five refreshes', async () => {
  await make();
  await rig.tell('Run 5 times: Run levels');
  await rig.until(rig.is('Run levels', 'done'), 8000);
  expect(starts()).toHaveLength(3);
  expect(rig.task('Run levels')?.result?.summary).toMatch(/^Ran for less than a minute. Last activity was “Completed 6 runs/);
  expect(texts().join('\n')).toContain('stopped after reaching “Run 5 times”');
});
test('Wait for a user stop despite a captain verdict', () => {
  for (const x of ['I say stop', 'until I say stop', 'until you say stop', 'you say stop']) expect(untilTold(x), x).toBe(true);
  for (const x of ['Run 20 times', 'I say stop or after 20 runs', 'page changes']) expect(untilTold(x), x).toBe(false);
});
test('Inspect periodically and ask after repeated drift', async () => {
  await make(1, 200);
  await rig.tell('Keep going: Run levels, Visit shop');
  await rig.until(rig.is('Visit shop', 'asking'), 8000);
  expect(hints).toEqual(['Leave the shop and return to level 3']);
  const t = rig.task('Visit shop');
  expect(t?.question?.text).toContain('It keeps visiting the shop');
  expect(t?.steady?.looked?.said).toBe('Visiting the shop');
  await rig.b.call('answer', { task: t?.id ?? '', text: 'Cancel task' });
  await rig.until(rig.is('Visit shop', 'done'));
});
test('Ask after three blocked rounds and reset on retry', async () => {
  await make();
  await rig.tell('Keep going: Run levels and get stuck');
  await rig.until(rig.is(' and get stuck', 'asking'));
  expect(starts()).toHaveLength(3);
  expect(rig.task(' and get stuck')?.question?.text).toBe('I couldn’t resume after three attempts. The level would not load after three tries. If you try again, it’ll start from the beginning. Try again?');
  await rig.b.call('retry', { task: rig.task(' and get stuck')?.id ?? '' });
  await rig.until(() => starts().length === 6 && rig.is(' and get stuck', 'asking')());
});
test('Stop after three empty completions', async () => {
  await make();
  await rig.tell('Keep going: Do nothing');
  await rig.until(rig.is('Do nothing', 'asking'));
  expect(starts().length).toBeLessThanOrEqual(3);
});
test('Renew the requested spending allowance on confirmation', async () => {
  await make();
  await rig.tell('Keep going: Long run and ask at $20');
  await rig.until(rig.is('Long run', 'working'));
  expect(rig.task('Long run')?.steady?.stopAt).toBe(20);
  spend(7);
  await rig.until(() => rig.task('Long run')?.steady?.usd === 7);
  expect(rig.task('Long run')?.state).toBe('working');
  spend(20.4);
  await rig.until(rig.is('Long run', 'asking'));
  expect(rig.task('Long run')?.question).toMatchObject({ kind: 'limit', text: expect.stringMatching(/cost \$20\.40. I’ve paused it at your spending limit. Keep going\?/) as string });
  await rig.b.call('retry', { task: rig.task('Long run')?.id ?? '' });
  await rig.until(rig.is('Long run', 'working'));
  expect(rig.task('Long run')?.steady?.stopAt).toBe(40.4);
});
test('Change the spending threshold during work', async () => {
  await make();
  await rig.tell('Keep going: Long run');
  await rig.until(rig.is('Long run', 'working'));
  await rig.tell('Ask at $9 instead');
  await rig.until(() => rig.task('Long run')?.steady?.stopAt === 9);
  expect(texts().join('\n')).toContain('I’ll pause “Long run” and ask at $9.');
  spend(6);
  await rig.until(() => rig.task('Long run')?.steady?.usd === 6);
  expect(rig.task('Long run')?.state).toBe('working');
});
test('Resume elapsed time and desktop state after restart', async () => {
  await make();
  await rig.tell('Keep going: Long run');
  await rig.until(() => !!rig.task('Long run')?.steady?.looked);
  const before = starts().length;
  await rig.b.close('quit');
  rig.open();
  spy();
  tidied = 0;
  await rig.until(() => starts().length > before && rig.is('Long run', 'working')(), 8000);
  expect(tidied).toBe(0);
  expect(rig.task('Long run')?.steady?.before).toBeGreaterThan(0);
  expect(orders.at(-1)?.text).toMatch(/Ongoing task. Completed rounds:/);
});
test('Notify once on the requested condition', async () => {
  await make();
  await rig.tell('Keep going: Notify me: Dragon appeared');
  await rig.until(() => starts().length >= 5);
  expect(texts().filter((t) => t.includes('A dragon appeared'))).toHaveLength(1);
});
test('Report repeated inspection failures once', async () => {
  await make(1, 400);
  rig.hands.shot = () => Promise.reject(new Error('broken'));
  const real = rig.hands.page;
  rig.hands.page = () => { throw new Error('broken'); };
  await rig.tell('Keep going: Long run');
  await rig.until(() => texts().some((t) => t.includes('couldn’t see how “Long run” was going')), 8000);
  await new Promise((ok) => setTimeout(ok, 600));
  expect(texts().filter((t) => t.includes('couldn’t see how “Long run”'))).toHaveLength(1);
  rig.hands.page = real;
});
test('Identify recurring work blocking queued tasks', async () => {
  await make();
  await rig.tell('Keep going: Run levels');
  await rig.until(rig.is('Run levels', 'working'));
  await rig.tell('Prepare Alpha');
  await rig.until(() => !!rig.task('Alpha'));
  expect(texts().at(-1)).toContain('“Alpha” is waiting for “Run levels” on Office 1.');
  await rig.tell('Stop running levels');
  await rig.until(rig.is('Alpha', 'done'));
});

test('Explain missing prices and renew every 300 calls', async () => {
  await make();
  await rig.b.call('addModel', {provider:'openrouter', name:'org/no-rate'});
  rig.b.state.models.hands = 'openrouter:org/no-rate';
  await rig.tell('Keep going: Long run and ask at $20');
  await rig.until(rig.is('Long run', 'working'));
  expect(texts().join('')).toContain('I can’t set a spending limit. I’ll pause and ask every 300 calls');
  const t = () => rig.task('Long run')!;
  expect(t().byCalls?.stop).toBe(300);
  spend(0, 300);
  await rig.until(rig.is('Long run', 'asking'));
  expect(t().question?.text).toContain('has used 300 model calls');
  expect(t().question?.text).not.toMatch(/cost|spent/);
  await rig.b.call('retry', { task: t().id });
  await rig.until(rig.is('Long run', 'working'));
  expect(t().byCalls?.stop).toBe(600);
});

test('Allow 150 unpriced calls without claiming zero cost', async () => {
  await make();
  await rig.b.call('addModel', {provider:'openrouter', name:'org/no-rate'});
  rig.b.state.models.hands = 'openrouter:org/no-rate';
  spend(0, 150);
  await rig.tell('Prepare Endless');
  await rig.until(rig.is('Endless', 'asking'));
  const t = rig.task('Endless')!;
  expect(t.byCalls?.stop).toBe(150);
  expect(t.question?.text).toContain('has used 150 model calls');
  expect(t.question?.text).not.toMatch(/cost|spent/);
});
