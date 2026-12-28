// Interrupt the captain while a request is in flight.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Rig } from '../fake/start.ts';

let rig: Rig | undefined;
afterEach(async () => { vi.restoreAllMocks(); await rig?.end(); rig = undefined; });
type Say = [string, object];
interface Message { role: string; content: string | null }
const response = (...calls: Say[]) => Response.json({ choices: [{ message: { tool_calls: calls.map(([name, args], i) => ({ id: `id${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) } }] });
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
const weekly: Say = ['send', { title: 'Weekly report', part: 'Write a weekly report' }];

test.each(['dispatch first', 'reply first'])('Report both dispatched work and advice for %s', async (order) => {
  const r = rig = await Rig.make(2, { supervise: false });
  const how: Say = ['say', { text: 'You need to delete the computer yourself: open Office 2, click Shut down, then Delete.' }];
  captain(() => order === 'dispatch first' ? response(weekly, how) : response(how, weekly));
  await r.tell('Write a weekly report, and delete Office 2');
  await idle(r);
  expect(said(r).join('')).toContain('I’ve assigned “Weekly report”');
  expect(said(r).join('')).toContain('click Shut down, then Delete');
  expect(r.b.state.tasks).toHaveLength(1);
});

test('Group two assignments even with a separate reply', async () => {
  const r = rig = await Rig.make(2, { supervise: false });
  captain(() => response(weekly, ['say', { text: 'I’m on step 2 of the introduction. I couldn’t find a price. What’s the budget?' }], ['send', { title: 'Weather', part: 'Check the weather' }]));
  await r.tell('How far along is the introduction? Write a weekly report and check the weather.');
  await idle(r);
  expect(said(r).filter((x) => x.includes('Weekly report'))).toHaveLength(1);
  expect(said(r).join('')).toMatch(/Weekly report.*Weather/);
  expect(said(r).join('')).toContain('I’m on step 2 of the introduction. I couldn’t find a price. What’s the budget?');
});

const obeys = (gate: Promise<void>) => async (n: number, _last: string, all: Message[]) => {
  if (n === 1) { await gate; return response(['look', {}]); }
  const now = all.findLast((m) => m.role === 'user')?.content ?? '';
  if (/Unfinished request/.test(now)) return now.includes('Never mind, don’t pay it') ? response(['say', { text: '' }]) : response(['send', { title: 'Pay water bill' }]);
  return now.includes('Never mind') ? response(['say', { text: 'OK, I won’t pay it.' }]) : now.includes('report') ? response(weekly) : response(['send', { title: 'Pay water bill' }]);
};
test('Cancel during inspection without dispatch or extra messages', async () => {
  const r = rig = await Rig.make(1, { supervise: false }), gate = Promise.withResolvers<void>();
  const asked = captain(obeys(gate.promise));
  await r.tell('Use a free computer to pay my water bill');
  await r.until(() => asked.length === 1);
  await r.tell('Never mind, don’t pay it');
  gate.resolve();
  await idle(r);
  expect(r.b.state.tasks).toHaveLength(0);
  expect(said(r)).toEqual(['OK, I won’t pay it.']);
});
test('Keep the original request when new work arrives during inspection', async () => {
  const r = rig = await Rig.make(2, { supervise: false }), gate = Promise.withResolvers<void>();
  const asked = captain(obeys(gate.promise));
  await r.tell('Use a free computer to pay my water bill');
  await r.until(() => asked.length === 1);
  await r.tell('Write a weekly report too');
  gate.resolve();
  await idle(r);
  expect(r.b.state.tasks.map((t) => t.title)).toEqual(['Weekly report', 'Pay water bill']);
});
test('Retry stale assignments after cancellation', async () => {
  const r = rig = await Rig.make(1, { supervise: false }), gate = Promise.withResolvers<void>();
  const asked = captain(async (n, last) => {
    if (n === 1) { await gate.promise; return response(['look', {}]); }
    if (n === 2) return response(['say', { text: 'OK, I won’t pay it.' }]);
    return last.startsWith('The user later said') ? response(['say', { text: '' }]) : response(['send', { title: 'Pay water bill' }]);
  });
  await r.tell('Use a free computer to pay my water bill');
  await r.until(() => asked.length === 1);
  await r.tell('Never mind, don’t pay it');
  gate.resolve();
  await idle(r);
  expect(asked).toHaveLength(4);
  expect(r.b.state.tasks).toHaveLength(0);
});
test('Ask only about work that failed to dispatch', async () => {
  const r = rig = await Rig.make(1, { supervise: false });
  r.w.speed = 0;
  captain(() => response(['send', { title: 'Write a notice', part: 'Write a notice' }], ['send', { title: 'Weather', part: 'Weather', computer: 'Office 9' }]));
  await r.tell('Write a notice and have Office 9 check the weather');
  await idle(r);
  expect(r.b.state.tasks).toHaveLength(1);
  expect(said(r).join('')).toContain('I assigned “Write a notice”');
});

const handed = (r: Rig) => { const texts: string[] = [], start = r.hands.start; r.hands.start = (agent, job) => { texts.push(job.text); return start(agent, job); }; return texts; };
const guide: Say = ['say', { text: 'You need to delete the computer yourself: open Office 2, click Shut down, then Delete.' }], plainWeekly: Say = ['send', { title: 'Weekly report' }];
test.each<[string, string, string, Say[][]]>([
  ['needs manual steps', 'Write a weekly report, and delete Office 2', 'The app already replied: “You need to delete the computer yourself', [[plainWeekly, guide]]],
  ['can’t create', 'Create another 99 computers and write a weekly report', 'Create computers', [[['create', { count: 99 }]], [plainWeekly, ['say', { text: 'I can’t create that many computers.' }]]]],
  ['shutdown requested', 'Shut down Office 2 and write a weekly report', 'Shut down: Office 2', [[['power', { computer: 'Office 2', do: 'shut_down' }], plainWeekly], [['say', { text: 'OK.' }]]]],
])('Identify the assigned part of a mixed request for %s', async (_name, text, not, rounds) => {
  const r = rig = await Rig.make(2, { supervise: false }), texts = handed(r);
  captain((n) => response(...rounds[Math.min(n, rounds.length) - 1] ?? []));
  await r.tell(text);
  await idle(r);
  await r.until(() => texts.length === 1);
  expect(r.b.state.tasks).toHaveLength(1);
  expect(texts[0]?.startsWith(text)).toBe(true);
  expect(texts[0]).toContain('Your task is “Weekly report”. Exclude these:');
  expect(texts[0]).toContain(not);
  expect(texts[0]).toContain('Follow the original request for everything else');
  expect(texts[0]).toContain('including ambiguous parts.');
});

const lastAsk = (all: Message[]) => all.findLast((m) => m.role === 'user')?.content ?? '';
async function during(first: string, later: string, ack: Say, after: (last: string) => Response) {
  const r = rig = await Rig.make(2, { supervise: false }), texts = handed(r), gate = Promise.withResolvers<void>();
  const asked = captain(async (n, last, all) => { if (n === 1) { await gate.promise; return response(['look', {}]); } return lastAsk(all).includes('Unfinished request') ? after(last) : response(ack); });
  await r.tell(first);
  await r.until(() => asked.length === 1);
  await r.tell(later);
  gate.resolve();
  await idle(r);
  return { r, asked, texts };
}
const fine: Say = ['say', { text: 'OK.' }], none: Say = ['say', { text: '' }], pay: Say = ['send', { title: 'Pay water bill', part: 'Pay my water bill' }];
test('Include later corrections when updating earlier work', async () => {
  const r = rig = await Rig.make(1, { supervise: false });
  const t = await r.add('Keep going: Long run', 'Long run'), hints: string[] = [], { hint } = r.hands;
  await r.until(() => t.state === 'working' && !r.b.state.thinking);
  r.hands.hint = (agent, id, text) => { hints.push(text); return hint(agent, id, text); };
  const gate = Promise.withResolvers<void>(), asked = captain(async (n, _last, all) => { if (n === 1) { await gate.promise; return response(['look', {}]); } return lastAsk(all).includes('Unfinished request') && n < 4 ? response(['change', { task: t.id, do: 'hint', text: 'Run 5 more each time' }]) : response(fine); });
  await r.tell('Have it run 5 more each time');
  await r.until(() => asked.length === 1);
  await r.tell('Sorry, I meant 8 more');
  gate.resolve();
  await idle(r);
  await r.until(() => hints.length > 0);
  expect(hints[0]).toMatch(/5 more[^]*8 more[^]*Later instructions override earlier ones/);
});
test('Include recent assignments in cancellation context', async () => {
  const r = rig = await Rig.make(1, { supervise: false }), gate = Promise.withResolvers<void>();
  const asked = captain(async (n, last, all) => {
    if (n === 1) { await gate.promise; return response(['send', { title: 'Pay water bill' }]); }
    const id = /(t-\d+)“Pay water bill”/.exec(lastAsk(all).split('History')[0] ?? '')?.[1];
    return id && last === lastAsk(all) ? response(['change', { task: id, do: 'cancel' }]) : response(fine);
  });
  await r.tell('Pay my water bill');
  await r.until(() => asked.length === 1);
  await r.tell('Never mind, don’t pay it');
  gate.resolve();
  await idle(r);
  expect(r.b.state.tasks).toHaveLength(0);
  expect(r.b.state.cancelled?.map((t) => t.title)).toEqual(['Pay water bill']);
});
test.each(['Don’t pay', 'Hold off on payment', 'Don’t pay it', 'Do not pay', 'No need to pay', 'No longer needed', 'I’ll pay it myself', 'Wait, hold on', 'I already paid', 'Ignore that last request', 'Don’t pay the water bill', 'Forget what I just said', 'Stop, don’t do it', 'Never mind', 'Cancel the water bill payment'])('Recognize cancellation in %s', async (later) => {
  const { r } = await during('Find a free computer and pay my water bill', later, fine, (last) => last.startsWith('The user later said') ? response(none) : response(pay));
  expect(r.b.state.tasks).toHaveLength(0);
});
test('Exclude unrelated work without claiming somebody took it', async () => {
  const r = rig = await Rig.make(2, { supervise: false }), texts = handed(r);
  captain((n) => n === 1 ? response(['power', { computer: 'Office 2', do: 'shut_down' }], plainWeekly) : response(fine));
  await r.tell('Shut down Office 2, write a weekly report and check tomorrow’s weather');
  await idle(r);
  await r.until(() => texts.length === 1);
  expect(texts[0]).toMatch(/Exclude these: Shut down: Office 2\.[^]*Follow the original request for everything else/);
  expect(texts[0]).not.toContain('Only do');
});

test('Update the existing assignment and card after a correction', async () => {
  const r = rig = await Rig.make(1, { supervise: false });
  r.w.speed = 0;
  captain(n => n === 1 ? response(['send', { title: 'Notify Alex' }]) : n === 2 ? response(['change', { do: 'hint', task: r.b.state.tasks[0]?.id, text: 'Send it to Sam instead' }]) : response(fine));
  await r.tell('Send the notice to Alex');
  await idle(r);
  await r.tell('Send it to Sam instead');
  await idle(r);
  expect(r.b.state.tasks.map(t => t.title)).toEqual(['Notify Sam']);
});

const received = (r: Rig, name: string) => readFileSync(join(r.dir, 'world', 'vm', 'pc-1', 'work', name), 'utf8');
test('Keep duplicate attachment names consistent and contents distinct', async () => {
  const r = rig = await Rig.make(1, { supervise: false });
  r.w.speed = 0;
  const name = 'Quote.xlsx', second = 'Quote (2).xlsx';
  const files = ['Alpha', 'Beta'].map((id) => {
    const path = join(r.dir, id, name);
    mkdirSync(join(r.dir, id));
    writeFileSync(path, id);
    const file = { id: id === 'Alpha' ? 'f-1' : 'f-2', name, kind: 'sheet' as const };
    r.b.grant(file.id, path);
    return file;
  });
  const asked = captain(() => response(['send', { title: 'Compare quotes' }]));
  await r.tell('Compare these two quotes', { files });
  await idle(r);
  expect(r.b.state.talk.find(m => m.from === 'user')?.files?.map(f => f.name)).toEqual([name, second]);
  expect(asked[0]?.at(-1)?.content).toContain(second);
  await r.until(() => r.w.log.some(x => x.startsWith('start ')));
  expect([received(r, name), received(r, second)]).toEqual(['Alpha', 'Beta']);
});

test.each([true, false])('Forward updates after file delivery for %s', async ok => {
  const r = rig = await Rig.make(1, { supervise: false });
  r.w.speed = 0;
  const name = 'Quote.xlsx', text = 'Include this one too';
  captain(n => n === 1 ? response(['send', { title: 'Compare quotes' }]) : response(['change', { task: r.b.state.tasks[0]?.id, do: 'hint', text }], ['say', { text: 'OK.' }]));
  await r.tell('Compare quotes');
  await r.until(() => r.w.log.some(x => x.startsWith('start ')));
  if (!ok) vi.spyOn(r.hands, 'put').mockRejectedValue(new Error('offline'));
  await r.tell(text, { files: [r.file(name, 'Beta')] });
  await idle(r);
  if (!ok) {
    expect(said(r).at(-1)).toContain('couldn’t copy');
    expect(r.w.log.some(x => x.startsWith('hint '))).toBe(false);
    return;
  }
  expect(received(r, name)).toBe('Beta');
  await r.until(() => r.w.log.some(x => x.startsWith('hint ') && x.includes(text + ' (Attached files are in the work folder: Quote.xlsx')));
});

test('Deduplicate repeated notes and preserve same-name files', async () => {
  const r = rig = await Rig.make(1, { supervise: false });
  r.w.speed = 0;
  const name = 'Quote.xlsx', second = 'Quote (2).xlsx', text = 'Compare this one too';
  captain(n => {
    if (n === 1) return response(['send', { title: 'Compare quotes' }]);
    const hint: Say = ['change', { task: r.b.state.tasks[0]?.id, do: 'hint', text }];
    return response(hint, hint, ['say', { text: 'OK.' }]);
  });
  await r.tell('Review this quote', { files: [r.file(name, 'Alpha')] });
  await r.until(() => r.w.log.some(x => x.startsWith('start ')));
  const path = join(r.dir, name);
  writeFileSync(path, 'Beta');
  r.b.grant('f-2', path);
  const put = vi.spyOn(r.hands, 'put');
  await r.tell(text, { files: [{ id: 'f-2', name, kind: 'sheet' }] });
  await idle(r);
  await r.until(() => r.w.log.some(x => x.startsWith('hint ') && x.includes(second)));
  expect(put).toHaveBeenCalledTimes(1);
  expect([received(r, name), received(r, second)]).toEqual(['Alpha', 'Beta']);
});
