import { afterEach, expect, test, vi } from 'vitest';
import { Rig } from '../../fake/start.ts';

let rig: Rig | undefined;
afterEach(async () => { vi.restoreAllMocks(); await rig?.end(); rig = undefined; });
type Say = [string, object];
interface Message { role: string; content: string | null }
const response = (...calls: Say[]) => Response.json({ choices: [{ message: { tool_calls: calls.map(([name, args], i) => ({ id: `id${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) } }] });
const nonsense = () => Response.json({ choices: [{ message: { content: '好的。' } }] });
const down = () => Response.json({}, { status: 503 });
function captain(reply: (n: number, last: string, all: Message[]) => Response | Promise<Response>) {
  const real = globalThis.fetch, asked: Message[][] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (u, init) => {
    if (!String(u).endsWith('/chat/completions')) return real(u, init);
    const { messages } = JSON.parse(String(init?.body)) as { messages: Message[] };
    asked.push(messages);
    return reply(asked.length, messages.at(-1)?.content ?? '', messages);
  });
  return asked;
}
const said = (r: Rig) => r.b.state.talk.filter((m) => m.from === 'boss').map((m) => m.text);
const idle = (r: Rig) => r.until(() => !r.b.state.thinking);
const weekly: Say = ['send', { title: '写周报', part: '写一份周报' }];

test('Explain failed computer creation without duplicating work', async () => {
  const r = rig = await Rig.make(1, { supervise: false }, 'zh');
  const asked = captain((n) => n === 1 ? response(['create', { count: 99 }]) : n === 2 ? response(weekly) : response(weekly, ['say', { text: '周报派出去了，但电脑没建成，开不下这么多。' }]));
  await r.tell('再建 99 台电脑，然后写一份周报');
  await idle(r);
  expect(asked).toHaveLength(3);
  expect(asked[2]?.at(-1)?.content).toContain('Earlier failure');
  expect(r.b.state.tasks).toHaveLength(1);
  expect(said(r)).toEqual(['好，“写周报”派出去了。', '电脑没建成，开不下这么多。']);
});

test.each([
  '好，周报派出去了，写好了告诉你。', '好的，我这就安排。', '两件同时进行。', '“写周报”正在办公 1 上做。', '已经安排好了，稍等。',
])('Suppress duplicate dispatch messages like %s', async (text) => {
  const r = rig = await Rig.make(2, { supervise: false }, 'zh');
  captain(() => response(weekly, ['say', { text }]));
  await r.tell('写一份周报');
  await idle(r);
  expect(said(r)).toEqual(['好，“写周报”派出去了。']);
  expect(r.b.state.tasks).toHaveLength(1);
});

const obeys = (gate: Promise<void>) => async (n: number, _last: string, all: Message[]) => {
  if (n === 1) { await gate; return response(['look', {}]); }
  const now = all.findLast((m) => m.role === 'user')?.content ?? '';
  if (/Unfinished request/.test(now)) return now.includes('算了，不用付了') ? response(['say', { text: '' }]) : response(['send', { title: '付水费' }]);
  return now.includes('算了') ? response(['say', { text: '好，不付了。' }]) : now.includes('周报') ? response(weekly) : response(['send', { title: '付水费' }]);
};
test('Cancel during inspection without dispatch or extra messages', async () => {
  const r = rig = await Rig.make(1, { supervise: false }, 'zh'), gate = Promise.withResolvers<void>();
  const asked = captain(obeys(gate.promise));
  await r.tell('找台空的帮我把水费付了');
  await r.until(() => asked.length === 1);
  await r.tell('算了，不用付了');
  gate.resolve();
  await idle(r);
  expect(r.b.state.tasks).toHaveLength(0);
  expect(said(r)).toEqual(['好，不付了。']);
});
test('Retry stale assignments after cancellation', async () => {
  const r = rig = await Rig.make(1, { supervise: false }, 'zh'), gate = Promise.withResolvers<void>();
  const asked = captain(async (n, last) => {
    if (n === 1) { await gate.promise; return response(['look', {}]); }
    if (n === 2) return response(['say', { text: '好，不付了。' }]);
    return last.startsWith('The user later said') ? response(['say', { text: '' }]) : response(['send', { title: '付水费' }]);
  });
  await r.tell('找台空的帮我把水费付了');
  await r.until(() => asked.length === 1);
  await r.tell('算了，不用付了');
  gate.resolve();
  await idle(r);
  expect(asked).toHaveLength(4);
  expect(r.b.state.tasks).toHaveLength(0);
});

const steady = async (r: Rig) => { const t = await r.add('一直：刷得久', '刷得久'); await r.until(() => t.state === 'working' && !r.b.state.thinking); return t; };
test.each([['irrelevant reply', nonsense], ['offline', down]] as const)('Stop on the second request even when the captain %s', async (_how, bad) => {
  const r = rig = await Rig.make(2, { supervise: false, pace: bad === down ? 10000 : 20 }, 'zh');
  const t = await steady(r), gate = Promise.withResolvers<void>();
  const asked = captain(async (n) => { if (n > 1) return bad(); await gate.promise; return response(['send', { title: '查天气' }]); });
  await r.tell('查一下天气');
  await r.until(() => asked.length === 1);
  await r.tell('那个先别刷了吧');
  gate.resolve();
  await idle(r);
  expect(said(r).join('')).toContain('先让“刷得久”停下');
  await r.until(() => t.state === 'done' || t.line === '正在停下');
  expect(r.task('查天气')).toBeDefined();
});
test('Ignore stop words in a completed request', async () => {
  const r = rig = await Rig.make(1, { supervise: false }, 'zh');
  const t = await steady(r), gate = Promise.withResolvers<void>();
  const asked = captain(async (n) => { if (n > 1) return nonsense(); await gate.promise; return response(['send', { title: '停水通知' }]); });
  await r.tell('写一份停水通知');
  await r.until(() => asked.length === 1);
  await r.tell('今天星期几');
  gate.resolve();
  await idle(r);
  expect(t.line).not.toBe('正在停下');
  expect(said(r).join('')).not.toContain('先让“刷得久”停下');
  const half = said(r).filter((x) => x.includes('没看明白')).join('');
  expect(half).toMatch(/“今天星期几”还没有安排/);
  expect(half).not.toContain('停水通知');
});
test('Stop first and name any unassigned work', async () => {
  const r = rig = await Rig.make(2, { supervise: false }, 'zh');
  await steady(r);
  const gate = Promise.withResolvers<void>(), asked = captain(async (n) => { if (n === 1) { await gate.promise; return response(['look', {}]); } return nonsense(); });
  await r.tell('查一下天气');
  await r.until(() => asked.length === 1);
  await r.tell('那个先别刷了吧');
  gate.resolve();
  await idle(r);
  expect(said(r).join('')).toContain('先让“刷得久”停下');
  expect(said(r).join('')).toContain('“查一下天气”还没有安排');
});

test('Remember and report computers created before disconnect', async () => {
  const r = rig = await Rig.make(1, { supervise: false, pace: 10000 }, 'zh');
  captain((n) => n === 1 ? response(['create', { count: 1 }]) : down());
  await r.tell('新建一台电脑，在上面写一份通知');
  await idle(r);
  expect(r.b.state.computers).toHaveLength(2);
  expect(said(r).filter((x) => x.startsWith('等了'))).toEqual(['等了五分钟，模型一直没有回应。已经新建了办公 2，这些不用再说。同一句话里要是还有别的事，也还没有安排。过一会儿只说还没安排的。']);
  vi.restoreAllMocks();
  const asked = captain(() => response(['say', { text: '好。' }]));
  await r.tell('写一份通知');
  await idle(r);
  expect(asked[0]?.at(-1)?.content).toContain('已经新建了办公 2');
});
test('Report tasks cancelled before disconnect', async () => {
  const r = rig = await Rig.make(1, { supervise: false, pace: 10000 }, 'zh');
  r.w.speed = 0;
  const t = await r.add('写一份介绍', '写一份介绍');
  await idle(r);
  captain((n) => n === 1 ? response(['change', { task: t.id, do: 'cancel' }]) : down());
  await r.tell('介绍不写了，改成写通知');
  await idle(r);
  expect(said(r).join('')).toContain(`“${t.title}”已经取消了，这些不用再说。`);
  expect(said(r).join('')).not.toMatch(/，还没有安排。过一会儿再发一次/);
});
test('Ask only about work that failed to dispatch', async () => {
  const r = rig = await Rig.make(1, { supervise: false }, 'zh');
  r.w.speed = 0;
  captain(() => response(['send', { title: '写通知', part: '写通知' }], ['send', { title: '查天气', part: '查天气', computer: '办公 9' }]));
  await r.tell('写通知，再让办公 9 查天气');
  await idle(r);
  expect(r.b.state.tasks).toHaveLength(1);
  expect(said(r).join('')).toContain('“写通知”已经派出去了，这些不用再说');
});
test('Avoid claiming ineffective changes', async () => {
  const r = rig = await Rig.make(1, { supervise: false, pace: 10000 }, 'zh');
  const t = await r.add('写一份介绍', '写一份介绍');
  await r.until(() => t.state === 'done' && !r.b.state.thinking);
  captain((n) => n < 3 ? response(['change', { task: t.id, do: 'cancel' }]) : down());
  await r.tell('介绍取消掉，再写通知');
  await idle(r);
  expect(said(r).join('')).not.toContain('已经取消了');
});

const handed = (r: Rig) => { const texts: string[] = [], start = r.hands.start; r.hands.start = (agent, job) => { texts.push(job.text); return start(agent, job); }; return texts; };
const guide: Say = ['say', { text: '删除电脑要你自己点：打开办公 2，先点“关机”，再点“删除”。' }], plainWeekly: Say = ['send', { title: '写周报' }];
test.each<[string, string, string, Say[][]]>([
  ['另一件只能指路', '写一份周报，另外把办公 2 删掉', 'The app already replied: “删除电脑要你自己点', [[plainWeekly, guide]]],
  ['没建成', '再建 99 台电脑，再写一份周报', 'Create computers', [[['create', { count: 99 }]], [plainWeekly, ['say', { text: '没建成，开不下这么多。' }]]]],
  ['同时关一台', '把办公 2 关了，再写一份周报', 'Shut down: 办公 2', [[['power', { computer: '办公 2', do: 'shut_down' }], plainWeekly], [['say', { text: '好。' }]]]],
])('Identify the assigned part of a mixed request for %s', async (_name, text, not, rounds) => {
  const r = rig = await Rig.make(2, { supervise: false }, 'zh'), texts = handed(r);
  captain((n) => response(...rounds[Math.min(n, rounds.length) - 1] ?? []));
  await r.tell(text);
  await idle(r);
  await r.until(() => texts.length === 1);
  expect(r.b.state.tasks).toHaveLength(1);
  expect(texts[0]?.startsWith(text)).toBe(true);
  expect(texts[0]).toContain('Your task is “写周报”. Exclude these:');
  expect(texts[0]).toContain(not);
  expect(texts[0]).toContain('Follow the original request for everything else');
  expect(texts[0]).toContain('including ambiguous parts.');
});
test('Preserve requirements elsewhere in the message', async () => {
  const r = rig = await Rig.make(2, { supervise: false }, 'zh'), texts = handed(r), text = '写一份周报，另外把办公 2 删掉，周报里不要写金额';
  captain(() => response(weekly, guide));
  await r.tell(text);
  await idle(r);
  await r.until(() => texts.length === 1);
  expect(texts[0]).toContain(text);
  expect(texts[0]).toContain('Follow the original request for everything else');
});
test.each<[string, Say[]]>([['no other reply', [weekly]], ['repeated assignment', [weekly, ['say', { text: '好，周报派出去了，写好了告诉你。' }]]]])('Pass a single request verbatim for %s', async (_name, calls) => {
  const r = rig = await Rig.make(1, { supervise: false }, 'zh'), texts = handed(r);
  captain(() => response(...calls));
  await r.tell('写一份周报');
  await idle(r);
  await r.until(() => texts.length === 1);
  expect(texts[0]).toBe('写一份周报');
});

const lastAsk = (all: Message[]) => all.findLast((m) => m.role === 'user')?.content ?? '';
async function during(first: string, later: string, ack: Say, after: (last: string) => Response) {
  const r = rig = await Rig.make(2, { supervise: false }, 'zh'), texts = handed(r), gate = Promise.withResolvers<void>();
  const asked = captain(async (n, last, all) => { if (n === 1) { await gate.promise; return response(['look', {}]); } return lastAsk(all).includes('Unfinished request') ? after(last) : response(ack); });
  await r.tell(first);
  await r.until(() => asked.length === 1);
  await r.tell(later);
  gate.resolve();
  await idle(r);
  return { r, asked, texts };
}
const fine: Say = ['say', { text: '好。' }], none: Say = ['say', { text: '' }], pay: Say = ['send', { title: '付水费', part: '把水费付了' }];
test.each<[string, Say[]]>([['one assignment', [['send', { title: '付水费' }]]], ['another reply', [['send', { title: '付水费' }], ['say', { text: '介绍还在写，写到第 2 步。' }]]]])('Give corrected amounts precedence for %s', async (name, calls) => {
  const { r, texts } = await during('找台空的，把 50 元水费付了', '改成付 80 元', fine, () => response(...calls));
  await r.until(() => texts.length === 1);
  const text = texts[0] ?? '';
  expect(text).toContain('50 元');
  expect(text).toMatch(/1\. 改成付 80 元[^]*Later instructions override earlier ones/);
  expect(text).toContain('These messages take precedence over conflicting notes above.');
  expect(text).toContain('Include additions');
  expect(text.includes('Your task is “付水费”')).toBe(name === 'another reply');
  if (name === 'another reply') expect(text.indexOf('Your task is')).toBeLessThan(text.indexOf('Later instructions override earlier ones'));
});
test('Include later corrections when updating earlier work', async () => {
  const r = rig = await Rig.make(1, { supervise: false }, 'zh');
  const t = await r.add('一直：刷得久', '刷得久'), hints: string[] = [], { hint } = r.hands;
  await r.until(() => t.state === 'working' && !r.b.state.thinking);
  r.hands.hint = (agent, id, text) => { hints.push(text); return hint(agent, id, text); };
  const gate = Promise.withResolvers<void>(), asked = captain(async (n, _last, all) => { if (n === 1) { await gate.promise; return response(['look', {}]); } return lastAsk(all).includes('Unfinished request') && n < 4 ? response(['change', { task: t.id, do: 'hint', text: '每次多刷 5 个' }]) : response(fine); });
  await r.tell('让它每次多刷 5 个');
  await r.until(() => asked.length === 1);
  await r.tell('说错了，是 8 个');
  gate.resolve();
  await idle(r);
  await r.until(() => hints.length > 0);
  expect(hints[0]).toMatch(/多刷 5 个[^]*是 8 个[^]*Later instructions override earlier ones/);
});
test.each(['payment first', 'payment last'])('Cancel both assignments together for %s', async (order) => {
  const find: Say = ['send', { title: '查电费', part: '再查一下电费' }];
  const { r } = await during('找台空的，把水费付了，再查一下电费', '都算了，不用办了', fine, (last) => last.startsWith('The user later said') ? response(none) : response(...order === 'payment first' ? [pay, find] : [find, pay]));
  expect(r.b.state.tasks).toHaveLength(0);
});
test('Include recent assignments in cancellation context', async () => {
  const r = rig = await Rig.make(1, { supervise: false }, 'zh'), gate = Promise.withResolvers<void>();
  const asked = captain(async (n, last, all) => {
    if (n === 1) { await gate.promise; return response(['send', { title: '付水费' }]); }
    const id = /(t-\d+)“付水费”/.exec(lastAsk(all).split('History')[0] ?? '')?.[1];
    return id && last === lastAsk(all) ? response(['change', { task: id, do: 'cancel' }]) : response(fine);
  });
  await r.tell('把水费付了');
  await r.until(() => asked.length === 1);
  await r.tell('算了，不用付了');
  gate.resolve();
  await idle(r);
  expect(r.b.state.tasks).toHaveLength(0);
  expect(r.b.state.cancelled?.map((t) => t.title)).toEqual(['付水费']);
});
test('Retry an empty response after an unrelated interruption', async () => {
  const { r, asked } = await during('找台空的，把水费付了', '再写一份周报', weekly, (last) => last.startsWith('Some work may remain') ? response(pay) : response(none));
  expect(asked).toHaveLength(4);
  expect(r.b.state.tasks.map((t) => t.title)).toEqual(['写周报', '付水费']);
});
test('Retry a no-work response only once', async () => {
  const { r, asked } = await during('找台空的，把水费付了', '再写一份周报', weekly, () => response(none));
  expect(asked).toHaveLength(4);
  expect(asked[3]?.at(-1)?.content).toContain('Already assigned since then: “写周报”. Never repeat these.');
  expect(r.b.state.tasks.map((t) => t.title)).toEqual(['写周报']);
});
test.each(['不付了', '先别付', '别付', '不要付', '不用付', '不需要了', '还是我自己付吧', '等一下，先别动', '我已经付过了', '撤回刚才那句', '水费不交了', '刚才说的当我没说', '停，别办', '不必了', '水费的事作废'])('Recognize cancellation in %s', async (later) => {
  const { r } = await during('找台空的，把水费付了', later, fine, (last) => last.startsWith('The user later said') ? response(none) : response(pay));
  expect(r.b.state.tasks).toHaveLength(0);
});
test.each(['再写一份周报', '顺便看看燃气费', '付完告诉我一声'])('Keep working on %s', async (later) => {
  const { asked } = await during('找台空的，把水费付了', later, fine, () => response(pay));
  expect(asked).toHaveLength(3);
});

test('Report an existing computer after an empty reply', async () => {
  const r = rig = await Rig.make(1, { supervise: false }, 'zh'), gate = Promise.withResolvers<void>();
  const asked = captain(async (n, _last, all) => { if (n === 1) { await gate.promise; return response(['create', { count: 1 }]); } return lastAsk(all).includes('Unfinished request') ? response(none) : response(weekly); });
  await r.tell('再建一台电脑');
  await r.until(() => asked.length === 1);
  await r.tell('再写一份周报');
  gate.resolve();
  await idle(r);
  expect(asked.at(-1)?.at(-1)?.content).toMatch(/Already handled: 已经新建了办公 2\./);
  expect(r.b.state.computers).toHaveLength(2);
});
test('Exclude unrelated work without claiming somebody took it', async () => {
  const r = rig = await Rig.make(2, { supervise: false }, 'zh'), texts = handed(r);
  captain((n) => n === 1 ? response(['power', { computer: '办公 2', do: 'shut_down' }], plainWeekly) : response(fine));
  await r.tell('把办公 2 关了，写一份周报，再查一下明天天气');
  await idle(r);
  await r.until(() => texts.length === 1);
  expect(texts[0]).toMatch(/Exclude these: Shut down: 办公 2\.[^]*Follow the original request for everything else/);
  expect(texts[0]).not.toContain('Only do');
});

const off2: Say = ['power', { computer: '办公 2', do: 'shut_down' }];
test.each(['写周报', '办公 2 不要关机', '把办公 2 上的文件删除', '关闭办公 2 的浏览器', '把办公 1 关掉', '把“关闭办公 2”写进通知', 'How do I shut down 办公 2?', 'Do not delete 办公 2', '打开浏览器，关了它', '删除办公 2，但别关机', 'Please delete 办公 2, but do not turn it off'])('Require permission to shut down Office 2 for %s', async text => {
  const r = rig = await Rig.make(2, { supervise: false }, 'zh');
  const asked = captain(n => response(n === 1 ? off2 : fine));
  await r.tell(text);
  await idle(r);
  expect(r.b.state.computers[1]?.state).toBe('on');
  expect(asked[1]?.at(-1)?.content).toContain('did not request shutdown');
});

test.each(['zh', 'en'] as const)('Explain shutdown and leave deletion to the user in %s', async language => {
  const r = rig = await Rig.make(2, { supervise: false }, 'zh');
  await r.b.call('setSettings', { language });
  const en = language === 'en';
  captain(n => n === 1 ? response(off2, weekly) : response(['say', { text: en ? '办公 2 was already off. Click Delete.' : '办公 2 本来就关着，删除要你自己点：打开办公 2，点“删除”就行。' }]));
  await r.tell(en ? 'Write a report and delete 办公 2' : '写一份周报，另外把办公 2 删掉');
  await idle(r);
  expect(r.b.state.computers[1]?.state).toBe('off');
  const answer = said(r).join('');
  expect(answer).toContain(en ? 'I shut down 办公 2' : '已经替你关了');
  expect(answer).toContain(en ? 'Delete' : '删除');
  expect(answer).not.toMatch(/本来|already off/);
});

test.each([
  ['写一份给“张三”的 50 字通知，存成 张三通知.txt', '说错了，给“李四”，存成 李四通知.txt', '写张三通知', '写李四通知', '做完了'],
  ['写 1 到 5，存成 数数1.txt', '文件名改成 数字1.txt', '写数数1.txt', '写数字1.txt', '做完了'],
  ['Send the report to Alice', 'Send it to Bob instead', 'Email Alice', 'Email Bob', ' is done.'],
])('Rename the card and completion message for %s', async (first, later, title, now, ending) => {
  const {r} = await during(first, later, fine, () => response(['send', { title }]));
  await r.until(() => r.b.state.tasks[0]?.state === 'done');
  expect(r.b.state.tasks[0]?.title).toBe(now);
  expect(said(r).join('')).toContain('“' + now + '”' + ending);
});

const notice = '新建一台，在上面写一份 50 字通知';
test.each([
  [0, '', notice, 'This is the newly created computer “办公 1”. Work here. Report only the task outcome and omit computer creation.'],
  [1, '办公 2', notice, 'This is the newly created computer “办公 2”. Work here. Report only the task outcome and omit computer creation.'],
  [2, '办公 3', notice, 'This is the newly created computer “办公 3”. Work here. Report only the task outcome and omit computer creation.'],
  [1, '办公 1', '新建一台，另外让办公 1 写一份 50 字通知', 'The app already created “办公 2”. Skip creation and questions about it. Only do the work assigned to this computer. Omit creation from the conclusion.'],
  [1, '', '新建一台，另外写一份 50 字通知', 'The app already created “办公 2”. Skip creation and questions about it. Only do the work assigned to this computer. Omit creation from the conclusion.'],
] as const)('Pass full instructions after creation with %i existing computers and target %s', async (before, computer, text, note) => {
  const r = rig = await Rig.make(before, { supervise: false }, 'zh'), texts = handed(r);
  if (!before) {
    await r.key();
    await r.until(() => r.b.state.memory.total > 0);
  }
  captain(n => n === 1 ? response(['create', { count: 1 }]) : response(['send', { title: '写通知', ...(computer ? { computer } : {}) }]));
  await r.tell(text);
  await r.until(() => texts.length === 1);
  expect(texts).toEqual([text + '\n\nThe app added the following context. These are not the user’s words:\n\n' + note]);
});

const weather: Say = ['send', { title: '查天气', part: '查天气' }];
test.each([false, true])('Request only missing details after %s', async answered => {
  const r = rig = await Rig.make(2, { supervise: false }, 'zh');
  const how: Say = ['say', { text: '查票价还需要你告诉我出发城市。' }];
  const asked = captain(n => n === 1 ? answered ? response(weekly, weather, how) : response(weekly, weather) : response(how));
  await r.tell('写一份周报，查天气，再查票价');
  await idle(r);
  expect(asked).toHaveLength(answered ? 1 : 2);
  if (!answered) expect(asked[1]?.at(-1)?.content).toContain('查票价');
  expect(said(r).join('')).toContain('出发城市');
  expect(r.b.state.tasks).toHaveLength(2);
});

test('Give no credit for shutting down an offline computer', async () => {
  const r = rig = await Rig.make(2, { supervise: false }, 'zh');
  await r.b.call('shutDown', { computer: r.b.state.computers[1]!.id });
  captain(n => n === 1 ? response(off2) : response(['say', { text: '办公 2 本来就关着，打开它，点“删除”。' }]));
  await r.tell('删除办公 2');
  await idle(r);
  expect(said(r).join('')).toContain('本来就关着');
  expect(said(r).join('')).not.toContain('已经替你关了');
});

test('Quote unclear work after a bare acknowledgment', async () => {
  const r = rig = await Rig.make(2, { supervise: false }, 'zh');
  const asked = captain(n => n === 1 ? response(weekly, weather) : response(fine));
  await r.tell('写一份周报，查天气，再查票价');
  await idle(r);
  expect(said(r).join('')).toContain('查票价');
  expect(asked).toHaveLength(2);
  expect(r.b.state.tasks).toHaveLength(2);
});

test('Preserve the first recipient when adding another task', async () => {
  const { r } = await during('把通知发给张三', '给李四写一封信', ['send', { title: '写信给李四' }], () => response(['send', { title: '发通知给张三' }]));
  expect(r.b.state.tasks.map(t => t.title)).toContain('发通知给张三');
});

test('Report the actual shutdown and retain other replies', async () => {
  const r = rig = await Rig.make(2, { supervise: false }, 'zh');
  captain(n => n === 1 ? response(['say', { text: '办公 2 本来就关着。哪天的票？' }], off2) : response(fine));
  await r.tell('查票价，另外把办公 2 删掉');
  await idle(r);
  const answer = said(r).join('');
  expect(answer).toContain('已经替你关了');
  expect(answer).toContain('哪天的票');
  expect(answer).not.toContain('本来就关着');
});

test('Use the latest recipient after two corrections', async () => {
  const r = rig = await Rig.make(1, { supervise: false }, 'zh');
  r.w.speed = 0;
  captain((n, last) => n === 1 ? response(['send', { title: '给张三写信' }]) : last.includes('User request') ? response(['change', { do: 'hint', task: r.b.state.tasks[0]?.id, text: last.split('User request:').pop()?.trim() }]) : response(fine));
  for (const line of ['给张三写信', '改发给李四', '改发给王五']) { await r.tell(line); await idle(r); }
  expect(r.b.state.tasks.map(t => t.title)).toEqual(['给王五写信']);
});

test('Identify unresolved work after duplicate submissions', async () => {
  const r = rig = await Rig.make(2, { supervise: false }, 'zh');
  const asked = captain(() => response(weekly, weather));
  await r.tell('写一份周报，查天气，再查票价');
  await idle(r);
  expect(said(r).join('')).toContain('查票价');
  expect(asked).toHaveLength(2);
  expect(r.b.state.tasks).toHaveLength(2);
});

test.each([
  ['给小王写一封信', '给小王写信', '给标题加粗'],
  ['给小王写一封信', '给小王写信', '给标题改成粗体'],
  ['给小王写一封信', '给小王写信', '写好给我看看'],
  ['Write a letter to Sam', 'Write to Sam', 'add a line to the end'],
  ['写周报，存成周报.docx', '写周报.docx', '再导出一份，存成周报.pdf'],
])('Keep the recipient or filename unchanged for %s, %s, %s', async (first, title, later) => {
  const r = rig = await Rig.make(1, { supervise: false }, 'zh');
  r.w.speed = 0;
  captain(n => n === 1 ? response(['send', { title }]) : response(['change', { do: 'hint', task: r.b.state.tasks[0]?.id, text: later }], fine));
  await r.tell(first);
  await idle(r);
  await r.tell(later);
  await idle(r);
  expect(r.b.state.tasks.map(t => t.title)).toEqual([title]);
});
