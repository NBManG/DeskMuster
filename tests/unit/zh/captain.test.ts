import { afterEach, expect, test, vi } from 'vitest';
import { Rig } from '../../fake/start.ts';

let rig: Rig | undefined;
afterEach(async () => { vi.restoreAllMocks(); await rig?.end(); rig = undefined; });
const response = (...calls: [string, object][]) => Response.json({ choices: [{ message: { tool_calls: calls.map(([name, args], i) => ({ id: 'id' + i, type: 'function', function: { name, arguments: JSON.stringify(args) } })) } }] });

function intercept(reply: (init: RequestInit) => Promise<Response>) {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((u, init) => String(u).endsWith('/chat/completions') ? reply(init!) : real(u, init));
}

test.each(['停下', '退出', '点停下'])('Disconnect on %s and discard late assignments', async (how) => {
  const r = rig = await Rig.make(1, { supervise: false }, 'zh');
  const t = how === '点停下' ? await r.add('一直：刷得久', '刷得久') : null;
  if (t) await r.until(() => t.state === 'working' && !r.b.state.thinking);
  let started = false, cut = false;
  intercept(({ signal }) => new Promise((resolve) => {
    started = true;
    signal?.addEventListener('abort', () => { cut = true; resolve(response(['send', { title: '迟到' }])); });
  }));
  await r.tell('帮我查天气', t ? { task: t.id } : {});
  await r.until(() => started);
  if (t) await r.b.call('cancel', { task: t.id });
  else if (how === '退出') await r.b.close('quit');
  else await r.tell('停下');
  expect(cut).toBe(true);
  if (how === '停下') expect(r.b.state.talk.at(-1)?.text).toBe('好，刚才那句先不办了。');
  expect(r.task('迟到')).toBeUndefined();
});

test('Report declined actions without details across retries and restarts', async () => {
  const r = rig = await Rig.make(1, { supervise: false }, 'zh');
  const task = await r.add('打开网页付水费，再做表格', '付水费');
  await r.until(() => task.state === 'asking');
  await r.b.call('answer', { task: task.id, text: '不可以' });
  await r.until(() => task.state === 'done');
  expect(task.steps[2]).toMatchObject({ state: 'todo', note: '你说不可以的部分没有做' });
  expect(r.b.state.talk.at(-1)?.text).toContain('结束了。付款你说不可以，所以我没有点付款');
  await r.crash();
  r.open();
  const seen: string[][] = [];
  intercept(async ({ body }) => {
    const messages = (JSON.parse(String(body)) as { messages: { content: string | null }[] }).messages;
    seen.push(messages.slice(1).map((m) => m.content ?? ''));
    const stale: [string, object] = ['change', { task: task.id, do: 'first' }];
    if (seen.length === 1) return response(['look', {}]);
    if (seen.length === 2) return response(stale);
    if (seen.length === 3) return response(stale, ['look', {}]);
    return response(['say', { text: '这件已经结束了。' }]);
  });
  await r.tell('看看付水费那件，能提到最前吗？');
  await r.until(() => !r.b.state.thinking);
  expect(seen).toHaveLength(4);
  for (const text of [seen[0]?.[0], seen[1]?.at(-1), seen[2]?.at(-1), seen[3]?.at(-2), seen[3]?.at(-1)]) {
    expect(text).toContain('结束了');
    expect(text).toMatch(/用户.*不可以.*没有做/);
    expect(text).toContain('其余步骤是否办妥未知');
    expect(text).not.toContain('做完了');
  }
  expect(JSON.stringify(seen)).not.toMatch(/确认并付款|星湾小区|没有点付款|水费\.xlsx|户号|47 元/);
  expect(r.b.state.talk.slice(-2).map((m) => m.text).join('')).not.toContain('做完了');
});

test('Treat omitted optional charts as normal completion', async () => {
  const r = rig = await Rig.make(1, { supervise: false }, 'zh');
  const task = await r.add('打开网页付水费，问图表，不提', '付水费');
  await r.until(() => task.state === 'asking');
  await r.tell('不用', { task: task.id });
  await r.until(() => task.state === 'done');
  let last = '';
  intercept(async ({ body }) => {
    last = String(body);
    return response(['say', { text: '这件做完了。' }]);
  });
  await r.tell('进度怎么样？');
  await r.until(() => !r.b.state.thinking);
  expect(last).toContain(`${task.title}”: 做完了`);
  expect(last).not.toContain('用户说了不可以');
});
