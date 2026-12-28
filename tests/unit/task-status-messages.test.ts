import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { join } from 'node:path';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FakeRelay } from '../../src/backend/fake/relay.ts';
import { modelInfo } from '../../src/backend/models.ts';
import { createRelay } from '../../src/backend/relay/relay.ts';
import { words } from '../../src/backend/real/words.ts';
import type { Task } from '../../src/contract/index.ts';
import { en } from '../../src/text/en.ts';
import { KEY, Rig } from '../fake/start.ts';

vi.mock('react', async (original) => ({ ...await original<typeof import('react')>(), useSyncExternalStore: (_s: unknown, read: () => unknown) => read() }));
let rig: Rig;
beforeEach(() => { vi.stubGlobal('window', { deskmuster: {} }); vi.stubGlobal('matchMedia', () => ({ matches: true })); vi.stubGlobal('localStorage', { getItem: () => null }); });
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllGlobals(); await rig.end(); });

const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const said = () => rig.b.state.talk.filter((m) => m.from === 'boss').map((m) => m.text);
const starts = () => rig.w.log.filter((l) => l.startsWith('start ')).length;
const orders = () => [...rig.w.machines.values()].map((m) => m.job?.order).filter((o) => o !== undefined);
const task = (title: string) => rig.task(title) as Task;
const breaks = (title: string) => rig.w.breakMachine(task(title).computer as string, 'failed');
async function reopen() { await rig.b.close('quit'); rig.open(); await rig.until(() => rig.b.state.computers.every((c) => c.state === 'on')); }
async function shown(at: object, part: 'Stage' | 'Quit'): Promise<string> {
  const { backend, view } = await import('../../src/ui/model.ts');
  const ui = { Stage: (await import('../../src/ui/stage.tsx') as unknown as { Stage: FunctionComponent }).Stage, Quit: (await import('../../src/ui/quit.tsx')).Quit };
  backend.set({ state: rig.b.state });
  view.set({ quitting: part === 'Quit', ...at });
  return renderToStaticMarkup(createElement(ui[part])).replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
}
test.each([['Failed job', 'Prepare Failed job'], ['Bad totals', 'Prepare Bad totals']])('Keep %s pending after computer failure', async (title, text) => {
  rig = await Rig.make(2);
  await rig.add(text, title);
  await rig.until(rig.is(title, 'asking'));
  const before = starts(), asked = task(title).question;
  breaks(title);
  await rig.until(() => rig.b.state.computers.some((c) => c.state === 'failed'));
  await wait(100);
  expect(said().at(-1)).toMatch(/^Office \d ran into a problem\.$/);
  expect([task(title).state, task(title).question, starts()]).toEqual(['asking', asked, before]);
});

test('Avoid claiming verification on accepted failed reviews', async () => {
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Bad totals', 'Bad totals');
  await rig.until(rig.is('Bad totals', 'asking'));
  await rig.b.call('answer', { task: t.id, text: 'Accept as is' });
  await rig.until(rig.is('Bad totals', 'done'));
  expect(t.result).toMatchObject({ summary: 'You accepted this even though it didn’t pass the check', accepted: true });
  expect(said().at(-1)).toBe('I’ve accepted “Bad totals” as you asked. It didn’t pass my check, so please take a look yourself.');
  for (const at of [{ kind: 'task', id: t.id }, { kind: 'results' }]) {
    const page = await shown({ at }, 'Stage');
    expect(page).toMatch(/You accepted this even though it didn’t pass the check\|/);
    for (const x of ['Checked', 'Couldn’t confirm']) expect(page).not.toContain(x);
  }
});
test('Preserve limit pauses across quit', async () => {
  rig = await Rig.make(1);
  await rig.add('Prepare Endless', 'Endless');
  await rig.until(rig.is('Endless', 'asking'));
  expect([task('Endless').question?.kind, task('Endless').redoes]).toEqual(['limit', false]);
  expect(await shown({}, 'Quit')).not.toContain('Start over: ');
  const before = starts();
  await reopen();
  await wait(200);
  expect([task('Endless').state, task('Endless').redo, starts()]).toEqual(['asking', null, before]);
});

const again = async (title: string) => { expect(await rig.b.call('retry', { task: task(title).id })).toEqual({ ok: true }); };
async function full(count: number): Promise<() => number[][]> {
  rig = await Rig.make(count);
  await rig.crash();
  const relay = new FakeRelay(rig.w.url), issue = vi.spyOn(relay, 'issue');
  rig.more = { relay }; rig.open();
  const t = await rig.add('Prepare Endless', 'Endless');
  await rig.until(rig.is('Endless', 'asking'));
  expect(t.question?.kind).toBe('limit');
  relay.spend(t.id, { calls: 150, usd: 1, unpriced: 0, over: 'calls' });
  return () => issue.mock.calls.map(([g]) => g).filter((g) => g.holder === t.id).map((g) => [g.calls, g.usd]);
}
test('Offer a fresh retry and allowance after restart at the limit', async () => {
  const limits = await full(1);
  await reopen();
  await rig.until(() => task('Endless').question?.kind !== 'limit');
  expect(task('Endless').question).toMatchObject({ kind: 'failed', text: 'This task hit its time or cost limit, so I paused it to ask you. DeskMuster has restarted since then, so it can’t pick up where it left off. If you try again, it’ll start from the beginning.' });
  await wait(100);
  expect(starts()).toBe(1);
  await again('Endless');
  expect(said().at(-1)).toBe('Starting “Endless” over from the beginning.');
  await rig.until(() => starts() === 2);
  expect([orders().at(-1)?.previous, limits().at(-1)]).toEqual([null, [300, 2]]);
});
test('Retry on another computer after failure at the limit', async () => {
  const limits = await full(2);
  const name = rig.b.state.computers.find((c) => c.id === task('Endless').computer)?.name as string;
  breaks('Endless');
  await rig.until(() => task('Endless').question?.kind === 'failed');
  expect(task('Endless').question?.text).toBe(`This task hit its time or cost limit, so I paused it to ask you. ${name} has had a problem since then, so it can’t pick up where it left off. If you try again, it’ll start from the beginning.`);
  await again('Endless');
  expect(said().at(-1)).toBe('Starting “Endless” over from the beginning.');
  await rig.until(() => starts() === 2);
  expect(limits().at(-1)).toEqual([300, 2]);
});
test('Prevent delegated spending increases after restart', async () => {
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Endless', 'Endless');
  await rig.until(rig.is('Endless', 'asking'));
  await reopen();
  await rig.until(() => task('Endless').question?.kind === 'failed');
  const fake = await import('../fake/model.ts'), { answer } = fake;
  vi.spyOn(fake, 'answer').mockImplementation((q) => q.tools[0]?.function.name !== 'arrange' ? answer(q)
    : { choices: [{ message: { tool_calls: [{ id: 'c', type: 'function', function: { name: 'arrange', arguments: JSON.stringify({ computers: [], tasks: [], power: [], changes: [{ task: t.id, do: 'retry', computer: '', text: '' }], say: 'OK, Continue.' }) } }] } }] });
  await rig.tell('Go ahead');
  await rig.until(() => said().some((x) => x.startsWith('OK, Continue.')));
  expect(said().at(-1)).toContain('“Endless” still needs your input');
  await wait(100);
  expect([task('Endless').state, starts()]).toEqual(['asking', 1]);
});

test('Resume with the same key after account funding', async () => {
  rig = await Rig.make(); await rig.crash();
  const relay = createRelay({ ledger: join(rig.dir, 'ledger'), url: () => rig.w.url, route: modelInfo }), raw = fetch;
  let money = true;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url === `${rig.w.url}/key`) return Response.json({ data: { limit_remaining: money ? 5 : 0 } });
    if (url !== `${rig.w.url}/chat/completions`) return raw(url, init);
    if (!money) return Response.json({ error: { message: 'Insufficient credits' } }, { status: 402 });
    return Response.json({ choices: [{ message: { tool_calls: [{ id: 'c', function: { name: 'arrange', arguments: JSON.stringify({ computers: [], tasks: [], changes: [], power: [], say: 'Done.' }) } }] } }], usage: { cost: 0.001 } });
  });
  rig.more = { relay, pace: 200 }; rig.open(); await rig.key();
  money = false;
  await rig.tell('Hello');
  await rig.until(() => rig.b.state.trouble?.kind === 'key');
  expect(en.trouble.key('OpenRouter')).toBe('Your OpenRouter key isn’t working. It may be invalid, or the account may be out of credits. Tasks are paused. Change the key, or add credits and enter the same key again.');
  expect(en.first.keyBadHow).toContain('account has credits');
  expect(said()).not.toContain('Done.');
  money = true;
  await rig.b.call('setKey', { provider: 'openrouter', key: KEY });
  await rig.until(() => rig.b.state.trouble === null && said().includes('Done.'));
});

test('Separate English computer names with a space', () => {
  expect([words('en').keptOn('Office 1'), words('en').keptOn('Office 1', false)]).toEqual(['You’re using Office 1, though, so I left it on.', 'You’re using Office 1, so I left it on.']);
});
