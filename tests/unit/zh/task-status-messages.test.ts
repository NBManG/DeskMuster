import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FakeRelay } from '../../../src/backend/fake/relay.ts';
import type { Task } from '../../../src/contract/index.ts';
import { zh } from '../../../src/text/zh.ts';
import { Rig } from '../../fake/start.ts';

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
  const { backend, view } = await import('../../../src/ui/model.ts');
  const ui = { Stage: (await import('../../../src/ui/stage.tsx') as unknown as { Stage: FunctionComponent }).Stage, Quit: (await import('../../../src/ui/quit.tsx')).Quit };
  backend.set({ state: rig.b.state });
  view.set({ quitting: part === 'Quit', ...at });
  return renderToStaticMarkup(createElement(ui[part])).replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
}

test('Explain restarts without promising a different computer', async () => {
  rig = await Rig.make(1, {}, 'zh');
  rig.w.speed = 0;
  await rig.add('做慢慢写甲', '慢慢写甲');
  await rig.until(() => starts() === 1);
  const id = task('慢慢写甲').computer;
  breaks('慢慢写甲');
  await rig.until(rig.is('慢慢写甲', 'queued'));
  expect(said().at(-1)).toBe('办公 1 出了问题，“慢慢写甲”要从头做。');
  expect([task('慢慢写甲').redo, zh.side.moved]).toEqual(['moved', '原来那台电脑出了问题，这件从头做']);
  await rig.b.call('start', { computer: id as string });
  await rig.until(() => starts() === 2);
  expect(task('慢慢写甲').computer).toBe(id);
});
test.each([['做不成', '做做不成'], ['永远不对', '做永远不对']])('Keep %s pending after computer failure', async (title, text) => {
  rig = await Rig.make(2, {}, 'zh');
  await rig.add(text, title);
  await rig.until(rig.is(title, 'asking'));
  const before = starts(), asked = task(title).question;
  breaks(title);
  await rig.until(() => rig.b.state.computers.some((c) => c.state === 'failed'));
  await wait(100);
  expect(said().at(-1)).toMatch(/^办公 \d 出了问题。$/);
  expect([task(title).state, task(title).question, starts()]).toEqual(['asking', asked, before]);
});
test('Ask before repeating possible payments', async () => {
  rig = await Rig.make(1, {}, 'zh');
  const t = await rig.add('做发邮件', '发邮件');
  await rig.until(rig.is('发邮件', 'asking'));
  rig.w.speed = 0;
  await rig.b.call('answer', { task: t.id, text: '可以' });
  await rig.until(rig.is('发邮件', 'working'));
  expect(task('发邮件').redoes).toBe(false);
  breaks('发邮件');
  await rig.until(rig.is('发邮件', 'asking'));
  expect(said().slice(-2)).toEqual(['办公 1 出了问题。', expect.stringMatching(/^“发邮件”有个问题要你决定。上次可能已经做过这一步：/)]);
  expect(task('发邮件').question?.kind).toBe('again');
});

test('Avoid claiming verification on accepted failed reviews', async () => {
  rig = await Rig.make(1, {}, 'zh');
  const t = await rig.add('做永远不对', '永远不对');
  await rig.until(rig.is('永远不对', 'asking'));
  await rig.b.call('answer', { task: t.id, text: '就这样收下' });
  await rig.until(rig.is('永远不对', 'done'));
  expect(t.result).toMatchObject({ summary: '没有通过核对，按你的意思收下', accepted: true });
  expect(said().at(-1)).toBe('“永远不对”按你的意思收下了。它没有通过核对，请你打开看一眼。');
  for (const at of [{ kind: 'task', id: t.id }, { kind: 'results' }]) {
    const page = await shown({ at }, 'Stage');
    expect(page).toMatch(/没有通过核对，按你的意思收下\|/);
    for (const x of ['已核对', '没能确认']) expect(page).not.toContain(x);
  }
});
test('Distinguish accepted unverified work from failed reviews', async () => {
  rig = await Rig.make(1, {}, 'zh');
  const fake = await import('../../fake/model.ts'), { answer } = fake;
  vi.spyOn(fake, 'answer').mockImplementation((q) => q.tools[0]?.function.name === 'verdict' && JSON.stringify(q.messages[1]).includes('没法看')
    ? { choices: [{ message: { tool_calls: [{ id: 'c', type: 'function', function: { name: 'verdict', arguments: JSON.stringify({ working: '', checks: [{ rule: '内容', n: 1, found: '', is: 'unseen' }], result: 'ask_user', wrong: '', say: '这份我看不清，要不要先收下？', options: ['再改一次', '不做了'], summary: '', unsure: '' }) } }] } }] }
    : answer(q));
  const t = await rig.add('做没法看', '没法看');
  await rig.until(rig.is('没法看', 'asking'));
  await rig.tell('做写乙'); await rig.tell('做写丙');
  await rig.until(() => rig.b.state.tasks.length === 3);
  await rig.until(() => rig.b.state.tasks.filter((x) => x.state === 'queued').length === 2);
  await rig.b.call('answer', { task: t.id, text: '就这样收下' });
  expect(t.result?.summary).toBe('没有核对过，按你的意思收下');
  expect(said().at(-1)).toBe('“没法看”按你的意思收下了。这份没有核对过，请你打开看一眼。');
  await rig.until(() => rig.b.state.tasks.every((x) => x.state === 'done'));
  expect(said().at(-1)).toBe('三件都做完了，“没法看”是按你的意思收下的，其他的我都核对过了。');
});

const LONG = '网站一直打不开'.repeat(40);
test.each([
  ['没有句号的补上', '反复重新计划，一直没有进展', '反复重新计划，一直没有进展。再做一次的话，会从头开始。'],
  ['太长的截断', LONG, `${LONG.slice(0, 200)}……再做一次的话，会从头开始。`],
  ['已经说过的不说两遍', '网站打不开。再做一次的话，会从头开始。', '网站打不开。再做一次的话，会从头开始。'],
  ['没留话的用自己的句子', '', '试了好几次都没有进展，先停下来了。再做一次的话，会从头开始。'],
])('Explain that retry starts over after %s', async (_what, own, text) => {
  rig = await Rig.make(1, {}, 'zh');
  rig.w.reason = own;
  await rig.add('做做不成', '做不成');
  await rig.until(rig.is('做不成', 'asking'));
  expect(task('做不成').question).toMatchObject({ kind: 'failed', text });
});

test('List only work that restarts after quit', async () => {
  rig = await Rig.make(4, {}, 'zh');
  await rig.add('做做不成', '做不成'); await rig.add('做永远不对', '永远不对'); await rig.add('做没完没了', '没完没了'); await rig.add('先问再做通知', '通知');
  await rig.until(() => ['做不成', '永远不对', '没完没了', '通知'].every((t) => rig.is(t, 'asking')()) && rig.is('不用问的', 'done')());
  await rig.b.call('cancel', { task: task('没完没了').id });
  await rig.add('做发邮件', '发邮件');
  await rig.until(rig.is('发邮件', 'asking'));
  rig.w.speed = 0;
  await rig.add('做慢慢写甲', '慢慢写甲');
  await rig.until(rig.is('慢慢写甲', 'working'));
  const page = await shown({}, 'Quit');
  const listed = rig.b.state.tasks.filter((t) => t.redoes).map((t) => t.title).sort();
  expect(listed).toEqual(['发邮件', '慢慢写甲']);
  for (const t of ['做不成', '永远不对', '通知']) expect(page).not.toContain(t);
  for (const t of listed) expect(page).toContain(t);
  expect(page).toContain('正在做的这 2 件任务会停下，下次打开时从头做：');
  expect(page).toContain('其他任务、做完的结果和电脑里的文件都会保留。已经付过款或发出过内容的任务，重做之前会先问你。');
  await reopen();
  await rig.until(() => listed.every((t) => task(t).redo === 'restarted'));
  for (const t of ['做不成', '永远不对', '通知']) expect([t, task(t).state, task(t).redo]).toEqual([t, 'asking', null]);
});
test('Explain external submission checks without an empty restart list', async () => {
  rig = await Rig.make(1, {}, 'zh');
  const keeps = '任务、做完的结果和电脑里的文件都会保留。';
  expect(await shown({}, 'Quit')).toContain(`|${keeps}|`);
  const t = await rig.add('做发邮件', '发邮件');
  await rig.until(rig.is('发邮件', 'asking'));
  rig.w.speed = 0;
  await rig.b.call('answer', { task: t.id, text: '可以' });
  await rig.until(rig.is('发邮件', 'working'));
  const page = await shown({}, 'Quit');
  expect(page).toContain(`|${keeps}已经付过款或发出过内容的任务，重做之前会先问你。|`);
  expect(page).not.toContain('从头做：');
});

const again = async (title: string) => { expect(await rig.b.call('retry', { task: task(title).id })).toEqual({ ok: true }); };
async function full(count: number): Promise<() => number[][]> {
  rig = await Rig.make(count, {}, 'zh');
  await rig.crash();
  const relay = new FakeRelay(rig.w.url), issue = vi.spyOn(relay, 'issue');
  rig.more = { relay }; rig.open();
  const t = await rig.add('做没完没了', '没完没了');
  await rig.until(rig.is('没完没了', 'asking'));
  expect(t.question?.kind).toBe('limit');
  relay.spend(t.id, { calls: 150, usd: 1, unpriced: 0, over: 'calls' });
  return () => issue.mock.calls.map(([g]) => g).filter((g) => g.holder === t.id).map((g) => [g.calls, g.usd]);
}
test('Require user confirmation for prior submissions after restart', async () => {
  rig = await Rig.make(1, {}, 'zh');
  await rig.add('做登记了没完', '登记了没完');
  await rig.until(rig.is('登记了没完', 'asking'));
  expect(task('登记了没完').question?.kind).toBe('limit');
  await reopen();
  await rig.until(() => task('登记了没完').question?.kind === 'again');
  expect(task('登记了没完').question?.text).toBe('时间或花费到了上限，停下来等你决定。后来 DeskMuster 重启过，前面做的接不上了，再做一次会从头开始。上次可能已经做过这一步：停车登记。再做一次可能会重复，还要做吗？');
  await again('登记了没完');
  expect(said().at(-1)).toBe('好，“登记了没完”从头再做一次。');
  await rig.until(() => starts() === 2);
});
test('Continue in place at the limit', async () => {
  const limits = await full(1);
  await again('没完没了');
  expect(said().at(-1)).toBe('好，“没完没了”接着做。');
  await rig.until(() => starts() === 2);
  expect([orders().at(-1)?.previous === null, limits().at(-1)]).toEqual([false, [300, 2]]);
});

test('Distinguish unreadable files from missing attachments', async () => {
  rig = await Rig.make(1, {}, 'zh');
  const t = await rig.add('做通知', '通知');
  await rig.until(rig.is('通知', 'done'));
  const file = t.files[0]!;
  for (const name of ['成品.zip', '网页.html', '脚本.py']) { file.name = name; expect(await rig.b.open(file.id)).toEqual({ ok: false, why: 'cannot-open' }); }
  file.name = '通知.docx';
  expect((await rig.b.open(file.id)).ok).toBe(true);
  expect(await rig.tell('做通知', { files: [{ id: 'file-9', name: '名单.xlsx', kind: 'sheet' }] })).toEqual({ ok: false, why: 'unreadable' });
  expect(rig.b.state.talk.at(-1)?.text).toBe(zh.fail.unreadable);
  expect([zh.fail['not-found'], zh.fail['cannot-open']]).toEqual(['找不到了，可能刚被删掉或者移走。', '这种文件不能在这里打开，请存到本机再看。']);
});
test('Avoid immediate start claims for unavailable computers', async () => {
  rig = await Rig.make(3, {}, 'zh');
  rig.w.speed = 0;
  const [one, two, three] = rig.b.state.computers;
  await rig.b.call('shutDown', { computer: two!.id });
  await rig.until(() => two!.state === 'off');
  rig.w.breakMachine(three!.id, 'failed');
  await rig.until(() => three!.state === 'failed');
  await rig.tell('先做慢慢写甲再做乙');
  await rig.until(rig.is('慢慢写甲', 'working'));
  await rig.add('做写丙', '写丙');
  const yi = rig.b.state.tasks.find((t) => t.title === '乙')!, bing = task('写丙');
  await rig.b.call('assign', { task: yi.id, computer: one!.id });
  expect(said().at(-1)).toBe('“乙”派给办公 1 了，等“慢慢写甲”做完就做。');
  for (const t of [yi, bing]) { await rig.b.call('assign', { task: t.id, computer: three!.id }); expect(said().at(-1)).toBe(`“${t.title}”派给办公 3 了，不过它开机失败了，要先在画面上点“再试一次”。`); }
  await rig.b.call('assign', { task: bing.id, computer: two!.id });
  expect(said().at(-1)).toBe('“写丙”派给办公 2 了，开机以后就做。');
  await rig.until(rig.is('写丙', 'working'));
  expect(bing.computer).toBe(two!.id);
});
