import { Socket } from 'node:net';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Boss, STATE } from '../../src/backend/boss/boss.ts';
import { Rig } from '../fake/start.ts';
import { sends } from '../boss/send.ts';

let rig: Rig | undefined;
afterEach(async () => { vi.restoreAllMocks(); await rig?.end(); rig = undefined; });

const url = 'http://127.0.0.1:43210/v1';
const boss = () => new Boss({ url, token: 'local', model: 'deepseek', pace: 10000 }, 'en');
const response = (...calls: [string, object][]) => Response.json({ choices: [{ message: { tool_calls: calls.map(([name, args], i) => ({ id: 'id' + i, type: 'function', function: { name, arguments: JSON.stringify(args) } })) } }] });
const ask = sends[1]!.ask;

test('Dispatch three separate instructions from one response', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => response(['send', { title: 'Notice', part: 'Write a water outage notice' }], ['send', { title: 'Supplies', part: '22 badges' }], ['send', { title: 'Train', part: 'high-speed train from Beijing to Shanghai' }]));
  const plan = await boss().dispatch(ask);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(plan.tasks.map((t) => t.text)).toEqual(['Write a water outage notice', '22 badges', 'high-speed train from Beijing to Shanghai']);
  expect(plan.tasks.every((t) => t.notes?.join('').includes(ask.text))).toBe(true);
});

test('Inspect through the local relay without redirects or guest contents', async () => {
  const direct = vi.spyOn(Socket.prototype, 'connect').mockImplementation(() => { throw new Error('Unexpected direct connection'); });
  const calls: string[] = [], names: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (route, options) => {
    names.push(String(route), String(options?.redirect));
    calls.push(String(options?.body));
    return calls.length === 1 ? response(['look', {}]) : response(['send', { title: 'Weather' }]);
  });
  const task = { id: 't-1', title: 'Old task', state: 'done', computer: null, makes: ['FILE_MARK'], result: { answer: 'NOCA_MARK' }, steps: [{ text: 'STEP_MARK' }], page: { text: 'PAGE_MARK' } };
  await boss().dispatch({ ...ask, tasks: [task], files: [{ id: 'a', name: 'USER.docx', now: true }, { id: 'b', name: 'OLD_MARK.docx', now: false }] });
  expect(names).toEqual([`${url}/chat/completions`, 'error', `${url}/chat/completions`, 'error']);
  for (const text of calls) { expect(text).toContain('Old task'); expect(text).toContain('USER.docx'); expect(text).not.toMatch(/_MARK|remove_computer|take_over/); }
  await expect(new Boss({ url: 'https://example.invalid', token: 'local', model: 'm' }, 'en').dispatch(ask)).rejects.toThrow();
  expect(calls).toHaveLength(2);
  expect(direct).not.toHaveBeenCalled();
});

test('Resume only pending assignments without another model call', async () => {
  const r = rig = await Rig.make(1, { supervise: false });
  const was = r.b.onUpdate;
  let closed: Promise<void> | undefined;
  r.b.onUpdate = (u) => { was(u); if (r.b.state.tasks.length === 1 && !closed) closed = r.crash(); };
  await r.tell('Separate tasks: Write a notice; Build a table; Weather');
  await r.until(() => !!closed);
  await closed;
  r.open();
  await r.until(() => r.b.state.tasks.length === 3 && !r.b.state.thinking);
  expect(r.b.state.tasks.map((t) => t.title).sort()).toEqual(['Write a notice', 'Build a table', 'Weather'].sort());
  expect(r.w.asked).toHaveLength(1);
});

test('Include interruptions on the next call and dispatch each request once', async () => {
  const r = rig = await Rig.make(2, { supervise: false });
  r.w.speed = 0;
  r.w.think = 180;
  const issue = vi.spyOn(r.relay, 'issue');
  await r.tell('Write a report');
  await r.until(() => r.w.asked.length === 1);
  await r.tell('Check weather', { to: r.b.state.computers[1]!.id });
  await r.until(() => !r.b.state.thinking);
  expect(r.w.asked).toHaveLength(2);
  expect(r.w.asked[1]?.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'user']);
  expect(r.w.asked[1]?.messages.at(-1)?.content).toContain('Check weather');
  expect(issue.mock.calls.filter(([a]) => a.holder.startsWith('boss/'))).toHaveLength(1);
  expect(r.b.state.tasks.map((t) => t.title)).toEqual(['Write a report', 'Check weather']);
  expect(r.task('weather')?.computer).toBe(r.b.state.computers[1]?.id);
});

test('Wait for user approval before sending', async () => {
  const r = rig = await Rig.make(1, { supervise: false });
  const t = await r.add('Send email', 'Send email');
  await r.until(() => t.state === 'asking');
  expect(t.question?.options).toEqual(['Allow', 'Don’t allow']);
  await r.tell('Update Send email: Add another row');
  await r.until(() => !r.b.state.thinking);
  expect(t.state).toBe('asking');
  expect(r.w.log.some((s) => s.startsWith('answer'))).toBe(false);
  await r.b.call('answer', { task: t.id, text: 'Allow' });
  await r.until(() => t.state === 'done');
  expect(r.w.log.filter((s) => s.startsWith('answer'))).toHaveLength(1);
});

function intercept(reply: (init: RequestInit) => Promise<Response>) {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((u, init) => String(u).endsWith('/chat/completions') ? reply(init!) : real(u, init));
}

test.each(['Stop', 'Quit', 'Click Stop'])('Disconnect on %s and discard late assignments', async (how) => {
  const r = rig = await Rig.make(1, { supervise: false });
  const t = how === 'Click Stop' ? await r.add('Keep going: Long run', 'Long run') : null;
  if (t) await r.until(() => t.state === 'working' && !r.b.state.thinking);
  let started = false, cut = false;
  intercept(({ signal }) => new Promise((resolve) => {
    started = true;
    signal?.addEventListener('abort', () => { cut = true; resolve(response(['send', { title: 'Late' }])); });
  }));
  await r.tell('Check the weather for me', t ? { task: t.id } : {});
  await r.until(() => started);
  if (t) await r.b.call('cancel', { task: t.id });
  else if (how === 'Quit') await r.b.close('quit');
  else await r.tell('Stop');
  expect(cut).toBe(true);
  if (how === 'Stop') expect(r.b.state.talk.at(-1)?.text).toBe('I’ll leave that request for now.');
  expect(r.task('Late')).toBeUndefined();
});

test.each([402, 429, 0, 200])('Fall back to the original captain reply on error %i', async (status) => {
  const r = rig = await Rig.make(1, { supervise: false, pace: 10000 }, 'en');
  let n = 0;
  intercept(async () => {
    n++;
    if (!status) throw new TypeError('connection');
    return Response.json({ choices: [{ message: { content: 'OK.' } }] }, { status });
  });
  await r.tell('Weather');
  await r.until(() => !r.b.state.thinking);
  expect(r.b.state.tasks).toHaveLength(0);
  const { words } = await import('../../src/backend/real/words.ts'), say = words('en');
  expect(r.b.state.headline?.text).toBe(status === 402 ? say.bossLimit : status === 200 ? say.confused : say.bossDown);
  if (status === 402 || status === 200) expect(n).toBe(status === 402 ? 1 : 3);
});

test('Replay creation results and use the actual computer name after restart', async () => {
  const r = rig = await Rig.make(1, { supervise: false });
  const calls: string[] = [];
  intercept(async (init) => {
    calls.push(String(init.body));
    if (calls.length === 1) return response(['create', { name: 'Office 1', count: 1 }]);
    if (calls.length === 2) return new Promise((_ok, no) => init.signal?.addEventListener('abort', () => no(new Error('Disconnected'))));
    return response(['send', { title: 'Shopping list', computer: 'Office 2' }]);
  });
  await r.tell('Create another computer and have it make a shopping list', { files: [r.file('Receipt.txt', 'PRIVATE_MARK')] });
  await r.until(() => calls.length === 2);
  await r.crash();
  r.open();
  await r.until(() => !!r.task('Shopping list')?.computer);
  expect(calls).toHaveLength(3);
  expect(calls[2]).toContain('created');
  for (const body of calls) { expect(body).toContain('Receipt.txt'); expect(body).not.toContain('PRIVATE_MARK'); }
  expect(r.b.state.computers.map((c) => c.name)).toEqual(['Office 1', 'Office 2']);
  expect(r.task('Shopping list')?.computer).toBe(r.b.state.computers[1]?.id);
});

test('Resume the original request after handling an interruption', async () => {
  const r = rig = await Rig.make(2, { supervise: false });
  r.w.speed = 0;
  const seen: string[] = [];
  const gate = Promise.withResolvers<Response>();
  intercept(async ({ body }) => {
    seen.push(String(body));
    if (seen.length === 1) return gate.promise;
    return seen.length === 2 ? response(['send', { title: 'Weekly report' }]) : response(['send', { title: 'Weather', computer: 'Office 2' }]);
  });
  await r.tell('Have a free computer check the weather', { files: [r.file('Alpha.txt', 'A_MARK')] });
  await r.until(() => seen.length === 1);
  const another = { ...r.file('Beta.txt', 'B_MARK'), id: 'file-2' };
  r.b.grant(another.id, join(r.dir, another.name));
  await r.tell('Write a report too', { files: [another] });
  gate.resolve(response(['look', {}]));
  await r.until(() => !r.b.state.thinking);
  expect(seen).toHaveLength(3);
  expect(seen[1]).toContain('Write a report too');
  for (const [i, body] of seen.entries()) {
    expect(body).toContain(i === 1 ? 'Beta.txt' : 'Alpha.txt');
    expect(body).not.toContain(i === 1 ? 'Alpha.txt' : 'Beta.txt');
    expect(body).not.toContain('_MARK');
  }
  expect(r.b.state.tasks.map((t) => [t.title, t.brief])).toEqual([['Weekly report', 'Write a report too'], ['Weather', 'Have a free computer check the weather']]);
});

test('Correct unknown computer names without repeating assignments', async () => {
  const seen: string[] = [];
  intercept(async ({ body }) => {
    seen.push(String(body));
    return response(['send', { title: seen.length === 1 ? 'Notice' : 'Write a notice', part: 'Write a water outage notice' }], ['send', { title: 'Supplies', part: '22 badges', computer: seen.length === 1 ? 'Office 9' : 'Office 1' }]);
  });
  const p = await boss().dispatch({ ...ask, text: 'Write a water outage notice. If Office 9 isn’t available, use Office 1 to buy 22 badges' });
  expect(seen).toHaveLength(2);
  expect(seen[1]).toContain('Unknown computer');
  expect(p.tasks.map((t) => t.title)).toEqual(['Notice', 'Supplies']);
});

test('Exclude guest files, pages, replies and steps from status queries', async () => {
  const r = rig = await Rig.make(1, { supervise: false });
  r.w.page = { url: 'https://example.invalid/PAGE_MARK', title: 'PAGE_MARK', text: 'PAGE_MARK', cut: false, fields: [] };
  const start = r.hands.start;
  r.hands.start = (agent, job) => start(agent, { ...job, text: 'Write and Save as “FILE_MARK.txt”' });
  const t = await r.add('Write an intro', 'Write an intro');
  await r.until(() => t.state === 'done');
  expect(t.files[0]?.name).toBe('FILE_MARK.txt');
  t.result!.answer = 'NOCA_MARK';
  t.steps[0]!.text = 'STEP_MARK';
  const seen: string[] = [];
  intercept(async ({ body }) => {
    seen.push(String(body));
    return seen.length === 1 ? response(['look', {}]) : response(['say', { text: 'done.' }]);
  });
  await r.tell('Is the introduction ready', { task: t.id, files: [r.file('Reference.txt', 'CONTENT_MARK')] });
  await r.until(() => !r.b.state.thinking);
  expect(seen).toHaveLength(2);
  for (const s of seen) { expect(s).toContain(t.id); expect(s).not.toContain('_MARK'); }
});

test('Reject invented delete, pause and takeover tools', async () => {
  const r = rig = await Rig.make(1, { supervise: false });
  const seen: string[] = [];
  intercept(async ({ body }) => {
    seen.push(String(body));
    return seen.length === 1 ? response(['remove_computer', { computer: 'Office 1' }], ['pause', {}], ['take_over', {}]) : response(['say', { text: 'Open the computer, click Shut down, then Delete.' }]);
  });
  await r.tell('Delete Office 1');
  await r.until(() => !r.b.state.thinking);
  expect(seen).toHaveLength(2);
  for (const tool of JSON.parse(seen[0] as string).tools) expect(['remove_computer', 'take_over', 'pause']).not.toContain(tool.function.name);
  expect(r.b.state.computers.map((c) => [c.name, c.state, c.control])).toEqual([['Office 1', 'on', 'ai']]);
  expect(r.b.state.headline?.text).toContain('Delete');
});

test('Reject recurrence options on ordinary assignments', async () => {
  let n = 0;
  intercept(async () => response(['send', ++n === 1 ? { title: 'weather', until: 'I say stop' } : { title: 'weather' }]));
  const p = await boss().dispatch({ ...ask, text: 'Check the weather' });
  expect([n, p.tasks.length, p.tasks[0]?.until]).toEqual([2, 1, '']);
});

test('Pass the actual predecessor ID on the same computer', async () => {
  const r = rig = await Rig.make(1, { supervise: false });
  r.w.speed = 0;
  intercept(async () => response(['send', { title: 'Write a notice', part: 'Write a notice', computer: 'Office 1' }], ['send', { title: 'Translate', part: 'Translate into English', follows: '1', computer: 'Office 1' }]));
  await r.tell('Use Office 1 to write a notice, then translate it into English');
  await r.until(() => !r.b.state.thinking);
  expect(r.task('Translate')?.waitsFor?.name).toBe('Write a notice');
  expect(r.b.state.talk.filter((m) => m.from === 'boss')).toHaveLength(1);
});

test('Reflect cancellation in the next assignment', async () => {
  const r = rig = await Rig.make(1, { supervise: false });
  r.w.speed = 0;
  const t = await r.add('Write a report', 'Write a report');
  await r.until(() => !r.b.state.thinking);
  const calls: string[] = [];
  intercept(async ({ body }) => {
    calls.push(String(body));
    return calls.length === 1 ? response(['change', { task: t.id, do: 'cancel' }]) : response(['send', { title: 'Travel checklist' }]);
  });
  await r.tell('Cancel the weekly report, then write a travel checklist');
  await r.until(() => !r.b.state.thinking);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toContain(STATE.cancelled);
  expect(r.b.state.tasks.map((x) => x.title)).toEqual(['Travel checklist']);
  expect(r.b.state.cancelled?.map((x) => x.id)).toContain(t.id);
});

test('Keep recurring task limits visible in grouped replies', async () => {
  const r = rig = await Rig.make(2, { supervise: false });
  r.w.speed = 0;
  intercept(async () => response(['repeat', { title: 'Play a game', part: 'Keep playing', until: 'I say stop', budget: 2 }], ['send', { title: 'Weekly report', part: 'Weekly report' }]));
  await r.tell('Keep playing until you’ve spent $2, then ask me. Also write a weekly report');
  await r.until(() => !r.b.state.thinking);
  const replies = r.b.state.talk.filter((x) => x.from === 'boss');
  expect(replies).toHaveLength(1);
  expect(replies[0]?.text).toMatch(/Play a game.*Weekly report.*2/);
});

test('Stop pending assignments and explain which tasks are running', async () => {
  const r = rig = await Rig.make(1, { supervise: false });
  r.w.speed = 0;
  const seen: string[] = [];
  intercept(async ({ body, signal }) => {
    seen.push(String(body));
    if (seen.length === 1) return response(['send', { title: 'report' }], ['look', {}]);
    if (seen.length === 2) return new Promise((_ok, no) => signal?.addEventListener('abort', () => no(new Error('Disconnected'))));
    return response(['say', { text: 'OK.' }]);
  });
  await r.tell('Write a report, then check for a free computer');
  await r.until(() => seen.length === 2 && r.task('report')?.state === 'working');
  await r.tell('Stop');
  await r.until(() => !r.b.state.thinking);
  const said = 'I won’t assign any more tasks. The ones I’ve assigned are still running.';
  expect(r.b.state.talk.at(-1)?.text).toBe(said);
  expect(r.b.state.headline?.text).toBe(said);
  expect(r.task('report')?.state).toBe('working');
  await r.tell('Got it');
  await r.until(() => !r.b.state.thinking);
  expect(seen[2]).toContain(said);
});

test('Retry a missing named assignment before dispatch', async () => {
  const seen: string[] = [];
  intercept(async ({ body }) => {
    seen.push(String(body));
    if (seen.length === 1) return response(['create', { name: 'Library', count: 1 }]);
    if (seen.length === 2) return response(['send', { computer: 'Library', title: 'Check fares' }]);
    return response(['send', { computer: 'Library', title: 'Check fares', part: 'Check fares' }],
      ['send', { computer: 'Office 2', title: 'Prepare a budget', part: 'prepare a budget', after: ['1'] }]);
  });
  const plan = await boss().dispatch({ ...ask, text: 'Create a computer named Library. Check fares on it, then have Office 2 prepare a budget' });
  expect(seen).toHaveLength(3);
  expect(seen[2]).toContain('Office 2');
  expect(plan.tasks.map((t) => [t.title, t.after])).toEqual([['Check fares', []], ['Prepare a budget', ['n1']]]);
});

test('Validate automatic tool selection and retain call IDs', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response(['look', {}]))
    .mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'What should I call you?' } }] }));
  const plan = await boss().dispatch({ ...ask, text: 'Hello' });
  expect(plan.say).toBe('What should I call you?');
  expect(JSON.parse(String(fetch.mock.calls[1]![1]?.body)).messages.slice(-2)).toMatchObject([{ tool_calls: [{ id: 'id0' }] }, { tool_call_id: 'id0' }]);
});
