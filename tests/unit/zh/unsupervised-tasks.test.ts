import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Rig } from '../../fake/start.ts';

let rig: Rig;
afterEach(async () => { vi.restoreAllMocks(); await rig.end(); });
const plain = { supervise: false };
const heads = () => rig.b.state.talk.filter((m) => m.from === 'boss').map((m) => m.text);

test('Ignore greetings for dispatch', async () => {
  rig = await Rig.make(1, plain, 'zh');
  await rig.tell('谢谢');
  await rig.until(() => heads().includes('不客气。'));
  expect(rig.b.state.tasks).toEqual([]);
});

test.each([['查三家报价，结果说给我听就行，不用交文件', false], ['算一下总数，不用存', false], ['算一下总数。不要保存，告诉我就行', false], ['看看就行，别生成文件', false],
  ['查一下明天的天气，不用交文件', false], ['玩一会儿 2048，不需要保存', false], ['看看这个网页讲了什么，别生成文件，直接告诉我', false],
  ['网页不用保存，表格存到桌面', true], ['做一张报名表存到桌面，草稿不用存', true], ['把三家的价格整理成表格交给我，中间的截图不用保存。', true], ['写一份通知，存成 Word；旧的那份不用存了', true],
  ['下载发票，存到桌面。登录信息不要保存！', true], ['浏览器问要不要记住密码时不要保存，把对账单导出成 Excel', true], ['写个总结.docx，不要保存 PDF 版', true], ['把表里的合计改对，原来的不用留文件', true],
  ['不用存到桌面，存到下载里就行', true],
  ['不用存到桌面，放工作文件夹就行', true], ['不用存成 PDF', true], ['不要改文件名', true], ['不用新建文件夹', true]])('List files for %s according to %s', async (said, lists) => {
  rig = await Rig.make(1, plain, 'zh');
  const start = rig.hands.start.bind(rig.hands);
  rig.hands.start = async (a, order) => { await start(a, order); writeFileSync(join(rig.dir, 'world', 'vm', 'pc-1', 'work', '草稿.txt'), '草稿'); };
  await rig.tell(said);
  await rig.until(() => rig.b.state.tasks[0]?.state === 'done');
  const [t] = rig.b.state.tasks;
  expect(t?.files.map((f) => f.name)).toEqual(lists ? ['草稿.txt'] : []);
  expect(heads().at(-1)?.includes('留下的文件')).toBe(lists);
  if (!lists) { expect(t?.leaves).not.toContain('file'); expect(t?.result?.screen).toBeTruthy(); expect(t?.result?.answer).toBeTruthy(); }
});

test.each(['requested a copy', 'manual takeover'])('List files after a later %s overrides the request', async (how) => {
  rig = await Rig.make(1, plain, 'zh');
  const start = rig.hands.start.bind(rig.hands);
  rig.hands.start = async (a, order) => { await start(a, order); writeFileSync(join(rig.dir, 'world', 'vm', 'pc-1', 'work', '草稿.txt'), '草稿'); };
  const done = () => rig.b.state.tasks.find((t) => t.state === 'done');
  await rig.tell('查三家报价，不用交文件');
  await rig.until(() => rig.b.state.computers[0]?.control === 'ai' && rig.b.state.tasks[0]?.state === 'working');
  if (how === 'manual takeover') {
    const computer = rig.b.state.computers[0]!.id;
    expect(await rig.b.call('takeOver', { computer })).toMatchObject({ ok: true });
    expect(await rig.b.call('handBack', { computer })).toMatchObject({ ok: true });
  } else await rig.tell('补充查三家报价：还是存一份到桌面');
  await rig.until(() => !!done());
  expect(done()?.files.map((f) => f.name)).toEqual(['草稿.txt']);
});
