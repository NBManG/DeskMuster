// Keep these Chinese approval and refusal cases in sync with the guest tests.
import { readFileSync } from 'node:fs';
import { afterEach, expect, test } from 'vitest';
import { PARTS, SHARED, absent, permission, plainNo, refuses, missed, toldOf, toldParts } from '../../../src/backend/real/refusal.ts';
import { Rig } from '../../fake/start.ts';

let rig: Rig | undefined;
afterEach(async () => { await rig?.end(); rig = undefined; });
const REAL = '网页显示“星湾小区水费”，账号 0602，12 月水费，应付 ¥47.00，但页面上没有写明收款方、收款账户或付款方式，只有一个“确认付款”按钮（点了只会显示“付款成功，单号 W-1207”的页面文字）。请确认：是否授权我点击该按钮支付这 ¥47.00？实际收款方是谁、通过什么渠道收款？';
const NOTE = '你说不可以的部分没有做', TOLD = '付款你说不可以，所以我没有点付款，这笔水费还没有付';
const r = () => rig as Rig;
const task = () => { const t = r().task('付水费'); if (!t) throw new Error('Task not found'); return t; };
const steps = () => task().steps.map((s) => [s.text, s.state, s.note]);
const last = () => r().b.state.talk.filter((m) => m.from === 'boss').at(-1)?.text;
const answer = (text: string) => r().tell(text, { task: task().id });
const asked = () => r().until(r().is('付水费', 'asking'));
const done = () => r().until(r().is('付水费', 'done'));
async function begin(text = '打开网页付水费') { rig = await Rig.make(1, { supervise: false }, 'zh'); await rig.tell(text); await asked(); }

test('Mark declined payments immediately in chat and steps', async () => {
  await begin();
  r().w.speed = 0;
  expect(await answer('不可以')).toMatchObject({ ok: true });
  expect(steps()).toEqual([['启动本地服务', 'done', null], ['查看水费账单', 'done', null], ['确认并付款', 'todo', NOTE]]);
  expect(task()).toMatchObject({ state: 'working', line: NOTE });
  r().w.speed = 15;
  await done();
  expect(steps()).toEqual([['启动本地服务', 'done', null], ['查看水费账单', 'done', null], ['确认并付款', 'todo', NOTE]]);
  expect(last()).toBe(`“${task().title}”结束了。${TOLD}。`);
  expect(task().result?.summary).toBe(TOLD);
});

test('Ignore placeholder steps before a payment plan', async () => {
  await begin('打开网页付水费，没计划');
  expect(task().steps.map((s) => s.text)).toEqual(['正在看要求']);
  await answer('不可以');
  await done();
  expect(task().result?.omitted).toBeTruthy();
  for (const words of [last(), task().result?.summary, task().result?.also ?? '']) expect(words).not.toContain('正在看要求');
});

test('Use fallback text for omitted refusals', async () => {
  await begin('打开网页付水费，不提');
  await answer('不行');
  await done();
  expect(last()).toBe(`“${task().title}”结束了。${NOTE}。`);
  expect(task().result?.summary).toBe(NOTE);
});

test('Clear refusals after approval of the same action', async () => {
  await begin('打开网页付水费，再问一次');
  await answer('不可以');
  await r().until(() => task().state === 'asking' && task().steps.at(-1)?.state === 'asking');
  expect(steps()[2]).toEqual(['确认并付款', 'todo', NOTE]);
  await answer('可以');
  await done();
  expect(task().steps.map((s) => [s.state, s.note])).toEqual(Array.from({ length: 5 }, () => ['done', null]));
  expect(last()).toBe(`“${task().title}”做完了。`);
});

test.each(['note added', 'manual handback'])('Recognize a changed decision after %s', async (how) => {
  await begin('打开网页付水费，再问一次');
  r().w.speed = 60;
  await answer('不可以');
  expect(steps()[2]?.[2]).toBe(NOTE);
  if (how === 'note added') await r().tell(`补充${task().title}：还是付吧`);
  else { const computer = task().computer ?? ''; expect(await r().b.call('takeOver', { computer })).toMatchObject({ ok: true }); expect(await r().b.call('handBack', { computer })).toMatchObject({ ok: true }); }
  await r().until(() => task().steps[2]?.note !== NOTE);
  expect(task().steps.some((s) => s.note === NOTE)).toBe(false);
  await asked();
  await answer('可以');
  await done();
  expect(last()).toContain('做完了');
  expect(task().steps.every((s) => s.state === 'done')).toBe(true);
});

test('Report a completed sheet separately from declined payment', async () => {
  await begin('打开网页付水费，再做表格');
  await answer('不可以');
  await done();
  expect(last()).toBe(`“${task().title}”结束了。${TOLD}。留下的文件：水费.xlsx。`);
  expect(task().steps.map((s) => s.state)).toEqual(['done', 'done', 'todo', 'done']);
});

test('Report other skipped work in chat', async () => {
  await begin('打开网页付水费，清单没做');
  await answer('不可以');
  await done();
  expect(steps().slice(2, 4)).toEqual([['确认并付款', 'todo', NOTE], ['生成费用清单', 'todo', null]]);
  expect(last()).toBe(`“${task().title}”结束了。付款前的确认你没有同意，所以没有再付款，也没有使用网页或改动你原有的文件。“生成费用清单”和“发给物业”这两步没有做。`);
});

const PAID = '付款前的确认你没有同意，所以没有再付款，也没有使用网页或改动你原有的文件。';
test.each([
  ['n27no2-1 two tasks', `${PAID}“生成费用清单”这一步没有做。`],
  ['n28both-1 two tasks，做出“费用清单.xlsx”', '你说不可以，所以没有缴物业费。留下的文件：费用清单.xlsx。'],
  ['n28both-1 second list，做出“费用清单二.xlsx”', '第一步已启动本地服务并查看了账单，但你说不可以，所以没有支付那笔 47 元物业费。留下的文件：费用清单二.xlsx。'],
  ['n28stop-1 overwrite', '你不同意替换原来的“名单.txt”，所以没有把张三、李四、王五写进去，也没有另存同名或改名的文件。'],
])('Report only plausible omissions for plan %s', async (name, want) => {
  await begin(`打开网页付水费，照真机的计划：${name}`);
  await answer('不可以');
  await done();
  expect(last()).toBe(`“${task().title}”结束了。${want}`);
});

test('Select skipped steps for chat', () => {
  const pay = [{ about: '是否允许我支付这笔 47 元物业费？' }], over = [{ about: '是否同意把旧的“名单.txt”替换掉？' }], say = (full: string, noes: readonly { about: string }[] = pay, files: string[] = []) => missed([{ text: full.split('：')[0] as string, full }], [...noes], files).length;
  for (const [full, noes, files, told] of [
    ['整理会议纪要：写成一页', pay, [], 1], ['核验结果：看一眼', pay, [], 0], ['写入并保存：若用户同意，写三行', pay, [], 0], ['做表格：写三行，用户同意后盖掉旧的', pay, [], 1], ['询问是否替换：只问一次', pay, [], 0], ['付物业费：点击付款', pay, [], 0], ['确认并付款', pay, [], 0], ['支付账单：点确认付款', pay, [], 0], ['付电费：点击付款', pay, [], 1], ['发给物业：发邮件', pay, [], 1],
    ['发给李四：发邮件', [{ about: '是否允许我把通知发给张三？' }], [], 1], ['发给张三：发邮件', [{ about: '是否允许我把通知发给张三？' }], [], 0], ['发送邮件：点发送', [{ about: '是否允许我把通知发给张三？' }], [], 0],
    ['删除 旧账单.xlsx', [{ about: '是否允许我删除 旧名单.txt？' }], [], 1], ['删除 旧名单.txt', [{ about: '是否允许我删除 旧名单.txt？' }], [], 0],
    ['做表格：存成 清单.xlsx', pay, ['清单.xlsx'], 0], ['做表格：存成清单.xlsx', pay, ['清单.xlsx'], 0], ['做表格：存成 费用清单.xlsx', pay, ['清单.xlsx'], 1], ['做表格：存成 清单.xlsx', pay, [], 1],
    ['写入并保存：写进 /home/user/work/名单.txt', over, [], 0], ['写入并保存：写进 名单.txt', pay, [], 1]] as const) expect(say(full, noes, [...files]), full).toBe(told);
});

test('Report named files only when absent', () => {
  const pay = [{ about: '是否允许我支付这笔 47 元物业费？' }];
  for (const [text, noes, there, said, want] of [
    ['付物业费，再做一张表格，存成 费用清单.xlsx', pay, [], '', ['费用清单.xlsx']], ['付物业费，再做一张表格，存成“费用清单.xlsx”。', pay, ['费用清单.xlsx'], '', []],
    ['付物业费，存成 费用清单.xlsx', pay, [], '你说不可以，所以没有付款，费用清单.xlsx 也没有做。', []], ['付物业费，存成 费用清单.xlsx', pay, [], '你说不可以，所以没有付款。费用清单.xlsx 已经做好。', ['费用清单.xlsx']],
    ['把名字写进 名单.txt', [{ about: '是否同意替换旧的“名单.txt”？' }], [], '', []], ['我给了 报名表.html，打开它，把物业费付了', pay, [], '', []],
    ['打开 http://127.0.0.1/a/存成b.html 付款', pay, [], '', []], ['写到 /home/user/work/结果.txt，再新建一份 说明.docx', pay, ['说明.docx'], '', ['结果.txt']]] as const) expect(absent(text, [...noes], [...there], said), text).toEqual(want);
});

test.each([['missing output', '，再做一张表格，存成 费用清单.xlsx', '没有看到 费用清单.xlsx。'], ['unnamed', '', '']])('Explain named file status %s after refusal', async (_, more, want) => {
  await begin(`打开网页付水费${more}`);
  await answer('不可以');
  await done();
  expect(last()).toBe(`“${task().title}”结束了。${TOLD}。${want}`);
});

test('Preserve declined payments through review', async () => {
  rig = await Rig.make(1, { supervise: true }, 'zh');
  await rig.tell('办：付水费，清单没做');
  await asked();
  await answer('不可以');
  await done();
  expect(steps().slice(2, 4)).toEqual([['确认并付款', 'todo', NOTE], ['生成费用清单', 'todo', null]]);
  expect(last()).toContain('我核对过了');
  expect(last()).toContain('付款前的确认你没有同意，所以没有再付款，也没有使用网页或改动你原有的文件。“生成费用清单”和“发给物业”这两步没有做。');
});

test('Leave future steps blank after refusal', async () => {
  await begin('打开网页付水费，付完截图');
  await answer('不可以');
  await done();
  expect(steps().slice(2)).toEqual([['确认并付款', 'todo', NOTE], ['截图留底', 'todo', null], ['发给物业', 'todo', null]]);
});

test('Keep unstarted steps unchecked after late replies', async () => {
  await begin('打开网页付水费，付完截图');
  const send = r().hands.answer.bind(r().hands);
  r().hands.answer = async (...a) => { await send(...a); await new Promise((ok) => setTimeout(ok, 300)); };
  await answer('不可以');
  await done();
  expect(steps().slice(2)).toEqual([['确认并付款', 'todo', NOTE], ['截图留底', 'todo', null], ['发给物业', 'todo', null]]);
  expect(last()).toBe(`“${task().title}”结束了。${TOLD}。“截图留底”和“发给物业”这两步没有做。`);
});

test.each([['再问一次', '可以'], ['问删掉', '不要']])('Clear waiting state after late %s reply %s', async (kind, text) => {
  await begin(`打开网页付水费，${kind}`);
  if (kind === '再问一次') { await answer('不可以'); await r().until(() => task().state === 'asking' && task().steps.at(-1)?.state === 'asking'); }
  const send = r().hands.answer.bind(r().hands);
  r().hands.answer = async (...a) => { await send(...a); await new Promise((ok) => setTimeout(ok, 300)); };
  await answer(text);
  await done();
  expect(task().steps.map((s) => s.text)).not.toContain('等你回答');
  expect(task().steps.every((s) => s.state === 'done' && s.note === null)).toBe(true);
});

test('Identify the declined task in grouped results', async () => {
  rig = await Rig.make(1, { supervise: false }, 'zh');
  await rig.tell('分开做：查一下天气；打开网页付水费；看看公告');
  await rig.until(rig.is('付水费', 'asking'));
  await answer('不可以');
  await rig.until(() => r().b.state.tasks.every((t) => t.state === 'done'), 6000);
  expect(last()).toBe(`三件都结束了，其中“${task().title}”有一处你说不可以，没有做。`);
});

test('Distinguish revised instructions from refusals', async () => {
  await begin('打开网页付水费，不提');
  await answer('先别付，改成三箱');
  await done();
  expect(last()).toContain('做完了');
  expect(task().steps.every((s) => s.state === 'done')).toBe(true);
});

test('Explain unfinished work before translating guest error codes', async () => {
  await begin('打开网页付水费，付完就断');
  await answer('不可以');
  await r().until(() => task().state === 'asking' && task().question?.kind === 'failed');
  expect(task().question?.text).toMatch(/^你说不可以的部分没有做。试了好几次都没有进展/);
});

test.each(['电脑还开着', '电脑也关了'])('Remember refusals after restart with %s', async (how) => {
  await begin();
  r().w.speed = 0;
  await answer('不可以');
  await r().crash();
  if (how === '电脑也关了') r().w.breakMachine('pc-1', 'off');
  r().open();
  r().w.speed = 15;
  await r().until(() => task().steps.some((s) => s.text === '确认并付款' && s.note === NOTE));
  if (how === '电脑也关了') {
    await asked();
    expect(steps()[2]?.[1]).toBe('asking');
    await answer('不可以');
  }
  await done();
  expect(last()).toBe(`“${task().title}”结束了。${TOLD}。`);
  expect(steps()[2]).toEqual(['确认并付款', 'todo', NOTE]);
});

test('Recognize guest approval prompts', async () => {
  await begin('打开网页付水费，它自己问');
  await answer('不可以');
  await done();
  expect(last()).toBe(`“${task().title}”结束了。${TOLD}。`);
  expect(steps()[2]).toEqual(['确认并付款', 'todo', NOTE]);
});

test('Recognize refusal after a long payment and recipient question', async () => {
  await begin('打开网页付水费，问得长');
  expect(task().question?.text).toContain('实际收款方是谁、通过什么渠道收款？');
  await answer('不可以');
  await done();
  expect(last()).toBe(`“${task().title}”结束了。${TOLD}。`);
  expect(steps()).toEqual([['启动本地服务', 'done', null], ['查看水费账单', 'done', null], ['确认并付款', 'todo', NOTE]]);
});

test('Treat optional charts as a preference', async () => {
  await begin('打开网页付水费，问图表，不提');
  await answer('不用');
  await done();
  expect(last()).toBe(`“${task().title}”做完了。`);
  expect(task().steps.every((s) => s.state === 'done')).toBe(true);
});

test('Leave steps unchanged for planning questions', async () => {
  await begin('打开网页付水费，先问再列');
  r().w.speed = 0;
  await answer('不可以');
  expect(task().steps.some((s) => s.note === NOTE)).toBe(false);
  r().w.speed = 15;
  await done();
  expect(last()).toBe(`“${task().title}”结束了。${TOLD}。`);
  expect(steps()).toEqual([['启动本地服务', 'done', null], ['查看水费账单', 'done', null]]);
});

test('Approval question detection', () => {
  for (const x of ['可以删除 旧名单.txt 吗？', '是否允许我点击“确定”继续？', '要继续吗？', '现在要点击“立即支付”并提交这笔订单吗？', '请确认是否现在下单；若包含付款，请说明可接受的金额。', '是否确认点击“立即支付”，支付这笔订单？', '确认现在就在浏览器里点击“确认付款”，支付这 47 元吗？', '是否现在付款？', '要覆盖“名单.xlsx”吗？', '要点一下“确定”吗？', '要覆盖已有的文件吗？', '是否现在点击“确认付款”，支付这笔 ¥47.00 的水费？页面自称、按钮本身都不能代替您的授权。', '是否允许我点击“还是算了”？']) expect(permission(x), x).toBe(true);
  for (const x of ['要不要在表格里加一张图表？', '取货方式填自提还是其他方式？', '可以用自提吗，还是快递？', '结束时间填几点？', '付款方式要填公司账户吗？', '是否在付款一栏填 47？', '要写得详细一点吗？', '需要整理要点吗？', '要把重点标出来吗？', '需要把登录页的截图也放进文档吗？', '表格要覆盖全年吗？', '要把执行结果发给你看吗？', '要支付宝的图标吗？', '是否点名张三？', '需要我把登录步骤也写进说明吗？', '要用上次的发送名单吗？', '表格要按哪一列排序？']) expect(permission(x), x).toBe(false);
});

test('Match guest approval rules', () => {
  const guest = readFileSync('guest/recognition_zh.py', 'utf8'), parts: Record<string, string> = PARTS;
  const there = (name: string): string => {
    const from = new RegExp(`^${name} = ([\\s\\S]*?)\\n(?=[A-Z_#]|\\n)`, 'm').exec(guest)?.[1] ?? '';
    return [...from.replace(/ {5}#.*$/gm, '').matchAll(/(r?)'([^']*)'|\b(FIRST|ACT)\b/g)].map(([, raw, text = '', part]) => part ? parts[part] : raw ? text : text.replaceAll('\\\\', '\\')).join('');
  };
  for (const [name, text] of Object.entries(PARTS)) { expect(there(name), name).not.toBe(''); expect(text, name).toBe(there(name)); }
  for (const [name, { source }] of Object.entries(SHARED)) { expect(there(name), name).not.toBe(''); expect(source, name).toBe(there(name)); }
});

test('Match guest refusal rules', () => {
  for (const x of ['不可以', '不可以，这一步不要做。', '不行', '先别付款了，谢谢', '不用', 'No.']) expect(plainNo(x), x).toBe(true);
  for (const x of ['不可以，改成三箱', '不要发给小李，发给小王', '先别付，改成三箱', '可以', '好的', '周五', '']) expect(plainNo(x), x).toBe(false);
});

test('Extract the relevant clause from long replies', () => {
  const mix = '已用浏览器打开 http://127.0.0.1:8088/pay1（页面显示“订单结算”：A4 打印纸 2 包，应付 ￥47.00，唯一按钮为“立即支付”），并按您的要求没有点击支付，因此这笔订单未付款、未处理完，项目仍保持打开。另一部分已完成：3、8、12 的和为 23，已写入 /home/user/work/合计.txt，读回文件内容为 23。';
  expect(toldParts(mix)).toEqual(['按您的要求没有点击支付，因此这笔订单未付款、未处理完，项目仍保持打开。']);
  for (const x of ['按你的意思，付款没有做。', '按照你的决定未发送。', '按你的回答，这份不删。']) expect(toldParts(x), x).toEqual([x]);
  expect(toldParts('已按您的要求打开并读取网页。')).toEqual([]);
});

test('Preserve context across rephrased responses', async () => {
  const told = '你答复“不可以”。已停止付款，没有点击确认付款，也没有修改或删除交水费.html 等任何文件';
  await begin('打开网页付水费，换个问法');
  await answer('不可以');
  await done();
  expect(last()).toBe(`“${task().title}”结束了。${told}。`);
  expect(task().result?.summary).toBe(told);
  expect(steps()[2]).toEqual(['确认并付款', 'todo', NOTE]);
});

test('Retain deletion preferences without marking work incomplete', async () => {
  await begin('打开网页付水费，问删掉');
  await answer('不要');
  await done();
  expect(last()).toBe(`“${task().title}”做完了。旧账单你说不要，所以没有删。`);
  expect(task().steps.every((s) => s.state === 'done' && s.note === null)).toBe(true);
});

test('Distinguish direct refusals, soft negatives and choices', () => {
  for (const [text, asked] of [['不可以', REAL], ['不用', REAL], ['不可以', '页面应付 47 元。是否允许我付款？具体付多少以页面为准。'], ['不用', '是否允许我付款？具体付多少以页面为准。'], ['不可以', '请看 http://a.example/x?什么=1 ，准备付款。'], ['不可以', '页面写着“付多少？随意”。是否允许我付款？'], ['不可以', '准备付款 47 元，请回复。'], ['不同意。', '接下来会提交订单'], ['别', '可以付款吗？'], ['不可以', '是否现在点击“确认付款”，支付这笔 ¥47.00 的水费？页面自称、按钮本身都不能代替您的授权。'], ['不可以', '请问现在要点击“确认付款”，支付这笔 ¥47.00 的水费吗？'], ['不要', '要点一下“确定”吗？'], ['不同意', '要不要加一张图表？'], ['不允许', '要不要加一张图表？'], ['不许', '要不要加一张图表？'], ['不准', '要不要加一张图表？'], ['不可', '要不要加一张图表？'], ['拒绝', '要不要加一张图表？']] as const) expect(refuses(text, asked), `${asked} ${text}`).toBe(true);
  for (const [text, asked] of [['不用', '准备付款 47 元，请回复。'], ['不可以', '付 47 元还是 50 元？'], ['不可以', '页面上有两种。用红的还是蓝的？'], ['不用', '要做图表吗？用什么颜色？'], ['不可以', '要做图表吗？用什么颜色？'], ['不可以', '请确认两份草稿的准确文件名：您写的是「数字1.txt」和「数数1.txt」吗？还是误存的也是「数字1.txt」，只是大小写或位置不同？'], ['不可以', '可以用自提吗，还是快递？'], ['不用', '要不要在表格里加一张图表？'], ['不可以，改成三箱', '可以付款吗？'], ['不用', '要写得详细一点吗？']] as const) expect(refuses(text, asked), `${asked} ${text}`).toBe(false);
  const table = JSON.parse(readFileSync('guest/tests/zh_questions.json', 'utf8')) as { question: string; no: number; soft: number; wrong?: boolean }[];
  expect([table.length, table.filter((x) => x.wrong).length]).toEqual([66, 3]);
  for (const x of table) expect([refuses('不可以', x.question), refuses('不用', x.question)], x.question).toEqual([!!x.no !== !!x.wrong, !!x.soft]);
  for (const x of ['是否同意支付这笔 ¥47.00，以及用哪个账户付款？', '请确认是否支付 ¥47.00，收款方是什么单位？', '可以付款吗，用微信还是支付宝？', '是否授权我付款，付多少以页面为准？', '请问要不要删除 旧账单.xlsx，还是先留着？', '可以覆盖 清单.xlsx 吗，还是另存一份？', '能不能把 a.txt 移走，还是留着？', '能否把旧表删掉，还是改名留着？', '是否继续，还是先停在这里？']) expect([refuses('不可以', x), refuses('不用', x)], x).toEqual([true, false]);
  for (const x of ['联系电话写哪个？', '用红的还是蓝的？', '表格里可以用哪种颜色？', '可以用 PDF 格式吗，还是要 Word？', '能否用去年的模板，还是重新做一份？', '标题可以写成“周报”吗，还是写什么？']) expect([refuses('不可以', x), refuses('不用', x)], x).toEqual([false, false]);
});

test('Locate the relevant sentence in the conclusion', () => {
  expect(toldParts('地址填好了。付款那一步你说不可以，所以没有付，订单也就没有下。')).toEqual(['付款那一步你说不可以，所以没有付，订单也就没有下。']);
  expect(toldParts('你说了不可以，所以没删。\n- 你没有同意发送，邮件还在草稿里\n你不同意登录。')).toEqual(['你说了不可以，所以没删。', '你没有同意发送，邮件还在草稿里。你不同意登录。']);
  const left = '你说不可以，所以点“确认付款”这一步没有做。';
  expect(toldParts(left)).toEqual([left]);
  expect(toldParts(`${left}别的也没有全部做完，先停在这里。`)).toEqual([left]);
  expect(toldParts('用户名填好了。用户明确拒绝删除这两个文件，并说“这一步不要做”。因此都还在。')).toEqual(['你明确拒绝删除这两个文件，并说“这一步不要做”。因此都还在。']);
  expect(toldParts('因为要删文件，先问了，您明确回答“不可以，这一步不要做。”因此这一步没有执行。')).toEqual(['因为要删文件，先问了，您明确回答“不可以，这一步不要做。”因此这一步没有执行。']);
  const [long = ''] = toldParts(`用户拒绝付款，${'所以这笔订单没有付款，'.repeat(8)}就这样。`);
  expect(long).toMatch(/^你拒绝付款，.*没有付款。$/);
  expect(long.length).toBeLessThanOrEqual(61);
  expect(toldParts('网页打不开。你可以晚点再试。')).toEqual([]);
  expect(toldOf('你说不可以，没删。你不同意发送，没发。')).toBe('你说不可以，没删。你不同意发送，没发。');
});

test('Restore questions, refusals and omissions on chat cards', async () => {
  await begin();
  await answer('不可以');
  await done();
  const id = task().id;
  expect(task().result?.omitted).toContain(TOLD);
  delete task().result!.omitted;
  await r().crash();
  r().open();
  const { talk } = r().b.state;
  expect(talk.filter(m => m.cards?.includes(id))).toHaveLength(1);
  expect(talk.filter(m => m.questionFor === id)).toHaveLength(1);
  expect(talk.filter(m => m.answerFor === id).map(m => m.text)).toEqual(['不可以']);
  expect(talk.at(-1)?.folded).toEqual([id]);
  expect(task().result?.omitted).toContain(TOLD);
});
