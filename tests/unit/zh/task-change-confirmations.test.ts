// Compare the final captain message with the changes that actually reached each task.
import { afterEach, expect, test, vi } from 'vitest';
import { change, make, tell, type Give } from '../../fake/zh/say.ts';
import { Rig } from '../../fake/start.ts';

let rig: Rig;
afterEach(async () => { vi.restoreAllMocks(); await rig.end(); });

const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const asked: string[] = [];
const say = (text: string, give: Give[], about?: string) => tell(rig, asked, text, give, about);
const starts = () => rig.w.log.filter((l) => l.startsWith('start ')).length;
const offs = () => rig.w.log.filter((l) => l.startsWith('off ')).length;
const DONE = '不过“甲”已经做完了，这次没有动。想改的话，再说一次要改哪里，我另做一件。';

async function finished() { rig = await Rig.make(2, {}, 'zh'); const t = await rig.add('做甲', '甲'); await rig.until(rig.is('甲', 'done')); return t; }
async function working() { rig = await Rig.make(2, {}, 'zh'); rig.w.speed = 0; const t = await rig.add('做甲', '甲'); await rig.until(rig.is('甲', 'working')); return t; }

test('Explain omitted actions only when the captain does not', async () => {
  const old = await finished(), wrong = { changes: [change(old.id, 'hint', '短一点')] };
  expect(await say('短一点', [wrong, {}], old.id)).toBe(`好，这就去办。${DONE}`);
  expect(await say('短一点', [wrong, { say: '它已经做完了，这次没有动。' }], old.id)).toBe('它已经做完了，这次没有动。');
});

test('Direct users to answer limit prompts once', async () => {
  rig = await Rig.make(1, {}, 'zh');
  const t = await rig.add('做没完没了', '没完没了');
  await rig.until(rig.is('没完没了', 'asking'));
  const told = '好，这就去办。不过“没完没了”还在等你回答，请打开那件任务回答。';
  expect(await say('接着做吧', [{ changes: [change(t.id, 'hint', '接着做')] }])).toBe(told);
  expect(await say('再做', [{ changes: [change(t.id, 'hint', '接着做'), change(t.id, 'retry')] }])).toBe(told);
  await wait(100);
  expect([t.state, t.question?.kind, starts()]).toEqual(['asking', 'limit', 1]);
});

test('Explain pending answers after failed reviews or retries', async () => {
  rig = await Rig.make(2, {}, 'zh');
  const a = await rig.add('做永远不对', '永远不对'), b = await rig.add('做发邮件', '发邮件');
  await rig.until(() => a.state === 'asking' && b.state === 'asking');
  const before = starts();
  expect(await say('接着做', [{ changes: [change(a.id, 'hint', '接着做'), change(b.id, 'retry')] }]))
    .toMatch(/^好，这就去办。不过(“永远不对”、“发邮件”|“发邮件”、“永远不对”)还在等你回答，请分别打开回答。$/);
  await wait(100);
  expect([a.state, b.state, starts()]).toEqual(['asking', 'asking', before]);
});

test('Distinguish ignored changes from delivered notes during work', async () => {
  const t = await working();
  const pc = t.computer;
  expect(await say('换到办公 2', [{ changes: [change(t.id, 'assign', '', '办公 2'), change(t.id, 'first')] }])).toBe('好，这就去办。不过“甲”已经开始做了，顺序和用哪台电脑都没有变。');
  expect(await say('重做', [{ changes: [change(t.id, 'retry')] }])).toBe('好，这就去办。不过“甲”还没做完，没有从头再来。');
  expect([t.state, t.computer, starts()]).toEqual(['working', pc, 1]);
  expect(await say('写短一点', [{ changes: [change(t.id, 'hint', '写短一点')] }])).toBe('好，这就去办。');
  await rig.until(() => rig.w.log.some((l) => l.startsWith('hint ') && l.includes('写短一点')));
});

test('Require cancellation before closing a busy computer', async () => {
  const t = await working();
  const pc = rig.b.state.computers.find((c) => c.id === t.computer)!;
  const off = { power: [{ computer: pc.name, do: 'shut_down' as const }] };
  expect(await say('关了它', [off])).toBe(`好，这就去办。不过${pc.name} 上的“甲”还没做完，所以没有关。要现在关，得先取消这件任务。`);
  expect(asked).toHaveLength(2);
  expect(asked[1]).toContain('cannot shut down');
  expect(await say('关了它', [off, {}])).toBe(`好，这就去办。不过${pc.name} 上的“甲”还没做完，所以没有关。要现在关，得先取消这件任务。`);
  expect([pc.state, offs()]).toEqual(['on', 0]);
  expect(await say('不做了，关了它', [{ ...off, changes: [change(t.id, 'cancel')] }])).toBe('好，这就去办。');
  expect(asked).toHaveLength(1);
  await rig.until(() => pc.state === 'off');
});

test('Explain rejected shutdown during startup', async () => {
  rig = await Rig.make(1, {}, 'zh');
  const pc = rig.b.state.computers[0]!;
  pc.state = 'starting';
  expect(await say('关了它', [{ power: [{ computer: pc.name, do: 'shut_down' }] }])).toBe('好，这就去办。不过办公 1 还没开好，所以没有关。等它开好了再说一次。');
});

test('Report startup blocked by memory limits', async () => {
  rig = await Rig.make(2, {}, 'zh');
  for (const c of rig.b.state.computers) await rig.b.call('shutDown', { computer: c.id });
  await rig.until(() => rig.b.state.computers.every((c) => c.state === 'off'));
  await rig.until(() => offs() === 2);
  await wait(100);
  rig.w.others = rig.w.total;
  await rig.until(() => rig.b.state.memory.others >= rig.b.state.memory.total);
  expect(await say('都开机', [{ power: [{ computer: '办公 1', do: 'start' }, { computer: '办公 2', do: 'start' }] }]))
    .toBe('好，这就去办。内存不够，办公 1、办公 2 这次没有开机。先关掉一些别的程序，再到“全部电脑”里点“开机”。');
  expect(rig.b.state.computers.map((c) => c.state)).toEqual(['off', 'off']);
});

const holiday = make('b', '写放假通知', '放假通知.docx', '写放假通知');
const none = (what: string) => `${what}不过“甲”已经做完了，这次没有动。想改的话，再说一次要改哪里，我另做一件。`;

test('Distinguish translation from editing the source', async () => {
  const old = await finished();
  const english = make('a', '翻成英文', '甲英文.docx', '把甲.docx 翻成英文，日期写 8 号', [{ name: '甲.docx', from: old.id }]);
  const words = '好，日期改成 8 号，再翻一份英文的。';
  expect(await say('把日期改成 8 号，再翻一份英文的', [{ say: words, changes: [change(old.id, 'hint', '日期改成 8 号')], tasks: [english] }], old.id)).toBe(none(words));
  expect(asked).toHaveLength(2);
  const both = [make('a', '改日期', '甲.docx', '把甲.docx 的日期改成 8 号，别的不动', [{ name: '甲.docx', from: old.id }]), { ...english, key: 'b', title: '再翻英文', files: [{ name: '甲.docx', from: 'a' }] }];
  expect(await say('把日期改成 8 号，再翻一份英文的', [{ say: words, tasks: both }], old.id)).toBe(words);
  expect(asked).toHaveLength(1);
});

test('Report omitted changes after retry', async () => {
  const old = await finished();
  const words = '好，日期改成 8 号，放假通知也派出去了。';
  expect(await say('把日期改成 8 号，另外写一份放假通知', [{ changes: [change(old.id, 'hint', '日期改成 8 号')], tasks: [holiday] }, { tasks: [holiday], say: words }], old.id)).toBe(none(words));
  expect(rig.b.state.tasks.map((t) => t.title).sort()).toEqual(['写放假通知', '甲'].sort());
});

test('Report skipped shutdown alongside other work', async () => {
  const t = await working(), pc = rig.b.state.computers.find((c) => c.id === t.computer)!;
  const words = `好，${pc.name} 这就关，放假通知也派出去了。`;
  expect(await say(`把${pc.name}关了，再写一份放假通知`, [{ power: [{ computer: pc.name, do: 'shut_down' }], tasks: [holiday] }, { tasks: [holiday], say: words }]))
    .toBe(`${words}不过${pc.name} 上的“甲”还没做完，所以没有关。要现在关，得先取消这件任务。`);
  await wait(100);
  expect(offs()).toBe(0);
});

test('Require a specific completion explanation', async () => {
  const old = await finished();
  expect(await say('把日期改成 8 号', [{ changes: [change(old.id, 'hint', '日期改成 8 号')] }, { say: '好，日期改成 8 号，做完了告诉你。' }], old.id)).toBe(none('好，日期改成 8 号，做完了告诉你。'));
});

test('Mention skipped shutdowns and limits despite completion wording', async () => {
  rig = await Rig.make(2, {}, 'zh');
  const l = await rig.add('做没完没了', '没完没了');
  await rig.until(rig.is('没完没了', 'asking'));
  expect(await say('接着做吧', [{ changes: [change(l.id, 'hint', '接着做')] }, { say: '好，接着做，做完了告诉你。' }])).toBe('好，接着做，做完了告诉你。不过“没完没了”还在等你回答，请打开那件任务回答。');
  rig.w.speed = 0;
  const t = await rig.add('做甲', '甲');
  await rig.until(rig.is('甲', 'working'));
  const pc = rig.b.state.computers.find((c) => c.id === t.computer)!;
  expect(await say('关了它', [{ power: [{ computer: pc.name, do: 'shut_down' }] }, { say: `好，等“甲”做完了，${pc.name} 就关。` }])).toBe(`好，等“甲”做完了，${pc.name} 就关。不过${pc.name} 上的“甲”还没做完，所以没有关。要现在关，得先取消这件任务。`);
});

test('Respect withdrawn cancellations and report failed actions', async () => {
  rig = await Rig.make(2, {}, 'zh');
  const a = await rig.add('做甲', '甲');
  await rig.until(rig.is('甲', 'done'));
  rig.w.speed = 0;
  const b = await rig.add('做乙', '乙');
  await rig.until(rig.is('乙', 'working'));
  expect(await say('甲短一点，乙先别管', [{ changes: [change(a.id, 'hint', '短一点'), change(b.id, 'cancel')] }, { say: '好，甲要短到多少字？乙照常做，没有动它。' }])).toBe(none('好，甲要短到多少字？乙照常做，没有动它。'));
  await wait(100);
  expect([b.state, rig.w.log.filter((l) => l.startsWith('stop'))]).toEqual(['working', []]);
});

test('Respect withdrawn retries and shutdowns', async () => {
  rig = await Rig.make(2, {}, 'zh');
  const f = await rig.add('做做不成', '做不成');
  await rig.until(rig.is('做不成', 'asking'));
  const a = await rig.add('做甲', '甲');
  await rig.until(rig.is('甲', 'done'));
  const before = starts(), idle = rig.b.state.computers.find((c) => !c.task)!;
  await say('甲短一点', [{ changes: [change(a.id, 'hint', '短一点'), change(f.id, 'retry')], power: [{ computer: idle.name, do: 'shut_down' }] }, { say: '好，甲要短到多少字？' }]);
  await wait(150);
  expect([starts() - before, f.state, offs(), idle.state]).toEqual([0, 'asking', 0, 'on']);
});

async function changed(done: boolean) {
  const old = await finished();
  if (!done) rig.w.speed = 0;
  await say('把日期改成 8 号', [{ tasks: [make('a', '改甲', '甲.docx', '日期改成 8 号，别的不动', [{ name: '甲.docx', from: old.id }])] }], old.id);
  await rig.until(rig.is('改甲', done ? 'done' : 'working'));
  return { old, now: rig.task('改甲')! };
}

const pc1 = '办公 1';
const off1 = { power: [{ computer: pc1, do: 'shut_down' as const }] };
const kept1 = '好，这就去办。不过办公 1 要做刚安排的任务，所以没有关。做完以后要关，再说一次。';
test.each([['one unassigned computer', 1, ''], ['two computers with a pinned task', 2, pc1]])('Delay shutdown until writing finishes for %s', async (_, count, computer) => {
  rig = await Rig.make(count, {}, 'zh');
  expect(await say('写一份放假通知，写完把办公 1 关了', [{ tasks: [{ ...holiday, computer }], ...off1 }])).toBe(kept1);
  await rig.until(rig.is('写放假通知', 'done'));
  expect([offs(), rig.b.state.computers[0]?.state]).toEqual([0, 'on']);
});

test('Report missing inputs as waiting', async () => {
  rig = await Rig.make(1, {}, 'zh');
  rig.w.speed = 0;
  await rig.tell('先做甲再做乙');
  await rig.until(() => rig.task('乙') !== undefined);
  await rig.until(rig.is('甲', 'working'));
  await rig.b.call('cancel', { task: rig.task('甲')!.id });
  await rig.until(rig.is('乙', 'asking'));
  expect(await say('乙提到最前', [{ changes: [change(rig.task('乙')!.id, 'first')] }])).toBe('好，这就去办。不过“乙”还在等你回答，请打开那件任务回答。');
  expect(asked[1]).not.toContain('has started');
});

test('Combine multiple failures without repeating filler', async () => {
  rig = await Rig.make(2, {}, 'zh');
  const a = await rig.add('做甲', '甲');
  await rig.until(rig.is('甲', 'done'));
  rig.w.speed = 0;
  const b = await rig.add('做乙', '乙');
  await rig.until(rig.is('乙', 'working'));
  const list = { changes: [change(a.id, 'cancel'), change(b.id, 'retry')] };
  const rest = '“甲”已经做完了，这次没有动。“乙”还没做完，没有从头再来。';
  expect(await say('都弄一下', [list])).toBe(`好，这就去办。不过${rest}`);
  rig.b.state.talk = [];
  await say('都弄一下', [{ ...list, say: '我看了一下。' }]).catch(() => '');
  expect(rig.b.state.headline?.text).toBe(rest);
}, 10000);

test('Suggest retry alongside notes on failed tasks', async () => {
  rig = await Rig.make(1, {}, 'zh');
  const f = await rig.add('做做不成', '做不成');
  await rig.until(rig.is('做不成', 'asking'));
  const hint = change(f.id, 'hint', '换个办法');
  expect(await say('换个办法再试', [{ changes: [hint] }, { changes: [hint, change(f.id, 'retry')] }])).toBe('好，这就去办。');
  expect(asked[1]).toContain('add retry');
  await rig.until(() => starts() === 2);
});

test('Avoid immediate start claims while offline or unauthorized', async () => {
  rig = await Rig.make(2, {}, 'zh');
  rig.w.speed = 0;
  await rig.add('做甲', '甲');
  await rig.until(rig.is('甲', 'working'));
  await rig.add('做乙', '乙');
  await rig.until(rig.is('乙', 'working'));
  const c = await rig.add('做丙', '丙');
  rig.w.provider = 'offline';
  await rig.until(() => rig.b.state.trouble !== null, 10000).catch(() => { rig.b.state.trouble = { kind: 'offline' } as never; });
  await rig.b.call('cancel', { task: rig.task('乙')!.id });
  const two = rig.b.state.computers.find((x) => !x.task)!;
  await rig.b.call('assign', { task: c.id, computer: two.id });
  expect(rig.b.state.headline?.text).toBe(`“丙”派给${two.name} 了，等任务恢复了就做。`);
}, 15000);

test('Replace internal IDs with names and exclude them from number checks', async () => {
  const { old, now } = await changed(true);
  expect(await say('存到我的桌面', [{ say: `好，改好的那份（${now.id}）在“改甲”里。打开 ${old.id} 的结果，点“存到我的电脑”。` }], old.id)).toBe('好，改好的那份在“改甲”里。打开“甲”的结果，点“存到我的电脑”。');
  await say('开头短一点', [{ tasks: [make('a', '开头改短', '甲.docx', `把 ${now.id} 交出的甲.docx 开头改短`, [{ name: '甲.docx', from: now.id }])] }], old.id);
  expect(asked).toHaveLength(1);
});
