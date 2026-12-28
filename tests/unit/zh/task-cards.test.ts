import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { Rig } from '../../fake/start.ts';
import * as worker from '../../fake/zh/deeds.ts';
import { historyOf } from '../../../src/ui/history.ts';

vi.mock('react', async original => {
  const react = await original<typeof import('react')>();
  return { ...react, useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read() };
});
let rig: Rig;
beforeAll(() => {
  vi.stubGlobal('window', { deskmuster: {} });
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.stubGlobal('localStorage', { getItem: () => null });
  return () => vi.unstubAllGlobals();
});
afterEach(async () => { vi.restoreAllMocks(); await rig?.end(); });

test.each([
  [worker.LEFT_LIST, '没有再付款'],
  [worker.ASKED_OTHERWISE + '费用清单还没有做成。', '已停止付款'],
  ['- **用户没有同意付款**，所以没有付钱\n- 费用清单还没有做成。', '所以没有付钱'],
  ['费用清单还没有做成。', '你说不可以的部分没有做'],
])('Show declined payments and unfinished lists once after reopening %s', async (said, refused) => {
  const { backend } = await import('../../../src/ui/model.ts');
  const { Card } = await import('../../../src/ui/card.tsx');
  rig = await Rig.make(1, { supervise: false }, 'zh');
  const deeds = worker.deeds;
  vi.spyOn(worker, 'deeds').mockImplementationOnce(order => deeds(order).map(step => step.ask ? { ...step, says: said } : step));
  await rig.tell('打开网页付水费，清单没做');
  await rig.until(rig.is('付水费', 'asking'));
  const id = rig.task('付水费')!.id;
  await rig.tell('不可以', { task: id });
  await rig.until(rig.is('付水费', 'done'));
  const check = () => {
    const state = rig.b.state;
    backend.set({ state });
    const rows = historyOf(state.talk, state.tasks);
    expect(rows.filter(row => row.task?.id === id)).toHaveLength(1);
    expect(rows.some(row => row.message?.text.includes('费用清单还没有做成'))).toBe(false);
    const row = rows.find(row => row.task?.id === id)!;
    const html = renderToStaticMarkup(createElement(Card, { task: row.task!, replies: row.replies }));
    expect(html).toContain('结束了');
    expect([...html.matchAll(new RegExp(refused, 'g'))]).toHaveLength(1);
    expect([...html.matchAll(/费用清单还没有做成/g)]).toHaveLength(1);
  };
  check();
  delete rig.task('付水费')!.result!.omittedInAnswer;
  await rig.crash();
  rig.open();
  check();
});

test.each<[string, string, string | null, string[], object?]>([
  ['点名的文件不在', '打开网页付水费，再做一张表格，存成 费用清单.xlsx', null, ['没有看到 费用清单.xlsx。']],
  ['回答里已经说了没有它', '打开网页付水费，再做一张表格，存成 费用清单.xlsx', '你说不可以，所以没有付钱。费用清单.xlsx 也没有做成。', ['费用清单.xlsx']],
  ['有步骤没做，它没提', '打开网页付水费，清单没做', '你说不可以，所以没有付钱。', ['“生成费用清单”和“发给物业”这两步没有做。', '你说不可以，所以没有付钱']],
  ['经过核对，有步骤没做', '办：付水费，清单没做', '你说不可以，所以没有付钱。', ['“生成费用清单”和“发给物业”这两步没有做。', '你说不可以，所以没有付钱'], { supervise: true }],
  ['有文件没取回来', '打开网页付水费，做表格', null, ['付款你说不可以，所以我没有点付款', '另外有 1 份没有取回来']],
])('Show refusals only once after %s', async (name, text, says, once, options = { supervise: false }) => {
  const { backend } = await import('../../../src/ui/model.ts');
  const { Card } = await import('../../../src/ui/card.tsx');
  rig = await Rig.make(1, options, 'zh');
  const deeds = worker.deeds;
  if (says) vi.spyOn(worker, 'deeds').mockImplementationOnce(order => deeds(order).map(step => step.ask ? { ...step, says } : step));
  if (name === '有文件没取回来') vi.spyOn(rig.hands, 'fetch').mockRejectedValue(new Error('disk'));
  await rig.tell(text);
  await rig.until(rig.is('付水费', 'asking'));
  const id = rig.task('付水费')!.id;
  await rig.tell('不可以', { task: id });
  await rig.until(rig.is('付水费', 'done'));
  const { state } = rig.b;
  backend.set({ state });
  const shown = historyOf(state.talk, state.tasks).filter(row => row.task?.id === id || row.message?.from === 'boss')
    .map(row => row.task ? renderToStaticMarkup(createElement(Card, { task: row.task, replies: row.replies })) : row.message!.text).join('\n');
  for (const words of once) expect(shown.split(words).length - 1, `${words}\n${shown}`).toBe(1);
  expect(shown).toContain('<p class="details">要点“确认付款”');
  expect(shown).not.toContain('有个问题要你决定');
});
