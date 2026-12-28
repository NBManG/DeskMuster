import { afterEach, expect, test, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nameless, numbers } from '../../../src/backend/boss/boss.ts';
import * as fake from '../../fake/model.ts';
import { change, make, tell, type Give } from '../../fake/zh/say.ts';
import { Rig } from '../../fake/start.ts';

let rig: Rig;
afterEach(async () => { vi.restoreAllMocks(); await rig.end(); });
const asked: string[] = [];
const say = (text: string, give: Give[], about?: string) => tell(rig, asked, text, give, about);
const offs = () => rig.w.log.filter((l) => l.startsWith('off ')).length;
const off = (computer: string) => ({ computer, do: 'shut_down' as const });
const reviews = () => rig.w.asked.filter((q) => q.tools[0]?.function.name === 'verdict').map((q) => (q.messages[1]!.content as { text?: string }[]).map((p) => p.text ?? '').join('\n'));
const LEFT = '不过“甲”已经做完了，这次没有动。', DONE = `${LEFT}想改的话，再说一次要改哪里，我另做一件。`;
const docx = (from: string) => [{ name: '甲.docx', from }];
const fix = (from: string, text = '日期改成 8 号，别的不动') => make('a', '改甲', '甲.docx', text, docx(from));
const busy = (name: string, title = '甲') => `不过${name} 上的“${title}”还没做完，所以没有关。要现在关，得先取消这件任务。`;

async function finished(n = 2) { rig = await Rig.make(n, {}, 'zh'); const t = await rig.add('做甲', '甲'); await rig.until(rig.is('甲', 'done')); return t; }
async function working(n = 2) { rig = await Rig.make(n, {}, 'zh'); rig.w.speed = 0; const t = await rig.add('做甲', '甲'); await rig.until(rig.is('甲', 'working')); return t; }

const RED = '好，标题改成红色，再导出一份 PDF。';
const pdf = (from: string) => make('p', '导出 PDF', '甲.pdf', '把甲.docx 导出成 PDF', docx(from));
test('Flag unfulfilled title edits alongside PDF export', async () => {
  const old = await finished();
  expect(await say('把标题改成红色，再导出一份 PDF', [{ say: RED, changes: [change(old.id, 'hint', '标题改成红色')], tasks: [pdf(old.id)] }], old.id)).toBe(RED + DONE);
  expect(asked).toHaveLength(2);
  expect(asked[1]).toContain('Export alone is not an edit.');
});
test('Report unchanged work after an export-only retry', async () => {
  const old = await finished(), words = '好，日期改成 8 号，再导出 PDF。';
  const english = make('p', '翻英文', '甲英文.docx', '翻成英文，日期 8 号', docx(old.id));
  expect(await say('日期改成 8 号，再导出一份 PDF', [{ changes: [change(old.id, 'hint', '日期改成 8 号')], tasks: [english] }, { say: words, tasks: [{ ...pdf(old.id), text: '把甲.docx 导出成 PDF，日期 8 号' }] }], old.id)).toBe(words + DONE);
});
test('Disambiguate overlapping task names', async () => {
  const old = await finished(), b = await rig.add('做甲英文', '甲英文');
  await rig.until(rig.is('甲英文', 'done'));
  const said = '好，“甲英文”已经做完了，这次没有动。', list = [change(old.id, 'hint', '落款改成教务处'), change(b.id, 'hint', '落款改成教务处')];
  expect(await say('两份的落款都改成教务处', [{ changes: list }, { say: said }], old.id)).toBe(said + DONE);
});
test('Distinguish cancellation from revision of completed work', async () => {
  const old = await finished();
  expect(await say('这份不要了', [{ say: '好，不要了。', changes: [change(old.id, 'cancel')] }], old.id)).toBe(`好，不要了。${LEFT}`);
  expect(await say('提前，短一点', [{ changes: [change(old.id, 'first'), change(old.id, 'hint', '短一点')] }], old.id)).toBe(`好，这就去办。${DONE}`);
});
test('Request the source and PDF for export revisions', async () => {
  const old = await finished();
  await say('导出 PDF', [{ tasks: [pdf(old.id)] }], old.id);
  await rig.until(rig.is('导出 PDF', 'done'));
  const made = rig.task('导出 PDF')!, both = { ...fix(old.id), makes: ['甲.docx', '甲.pdf'] };
  expect(await say('日期改成 8 号', [{ changes: [change(made.id, 'hint', '日期改成 8 号')] }, { tasks: [both] }], made.id)).toBe('好，这就去办。');
  expect(asked[0]).toContain(`Output “甲.pdf” was exported from ${old.id}, file “甲.docx”`);
  expect(asked[1]).toContain(`files from ${old.id} named “甲.docx”, set makes to “甲.docx”, “甲.pdf”`);
  await rig.until(rig.is('改甲', 'done'));
  await say('谢谢', [{}], made.id);
  expect(asked[0]).toContain(`Output “甲.pdf” was exported from ${rig.task('改甲')!.id}, file “甲.docx”`);
});

test.each([['inspection only', '我看了一下。', ''], ['withdrawn shutdown', '好，两台都先不关。', '好，两台都先不关。不过']])('Shut down the idle computer after withdrawn requests in %s', async (_, words, front) => {
  const t = await working(), here = rig.b.state.computers.find((c) => c.id === t.computer)!, idle = rig.b.state.computers.find((c) => c !== here)!;
  expect(await say('两台都关了', [{ power: [off('办公 1'), off('办公 2')] }, { say: words }])).toBe(`${front}${busy(here.name).slice(2)}${idle.name} 按你说的关了。`);
  await rig.until(() => offs() === 1);
  expect([here.state, idle.state]).toEqual(['on', 'off']);
});
test('Avoid repeating shutdown confirmations', async () => {
  const t = await working(), here = rig.b.state.computers.find((c) => c.id === t.computer)!, idle = rig.b.state.computers.find((c) => c !== here)!;
  expect(await say('两台都关了', [{ power: [off(here.name), off(idle.name)], say: `好，${idle.name.replace(' ', '')}这就关。` }])).toBe(`好，${idle.name.replace(' ', '')}这就关。${busy(here.name)}`);
  await rig.until(() => idle.state === 'off');
});
test('Report unmentioned shutdowns after correction', async () => {
  const t = await working(), here = rig.b.state.computers.find((c) => c.id === t.computer)!, idle = rig.b.state.computers.find((c) => c !== here)!;
  expect(await say('两台都关了', [{ power: [off('办公 1'), off('办公 2')] }, { say: '我看了一下。', power: [off(idle.name)] }])).toBe(`${busy(here.name).slice(2)}${idle.name} 按你说的关了。`);
});
test('Retry missing shutdowns once and report busy computers', async () => {
  const t = await working(), here = rig.b.state.computers.find((c) => c.id === t.computer)!, idle = rig.b.state.computers.find((c) => c !== here)!;
  expect(await say('两台都关了', [{ say: '好，知道了，甲还在做，关机就停了。' }, { say: '我看了一下。', power: [off('办公 1'), off('办公 2')] }])).toBe(`${busy(here.name).slice(2)}${idle.name} 按你说的关了。`);
  expect(asked[1]).toContain('power is empty');
  for (const text of ['等甲做完再关机', '办公 1 先别关机', '把通知里“关了灯再走”那句去掉', '你好']) { await say(text, [{ say: '好，知道了。' }]); expect([text, asked.length]).toEqual([text, 1]); }
});

const given = (name: string, k: number) => { const to = join(rig.dir, 'mine'), path = join(to, name), id = `mine-${k}`; mkdirSync(to, { recursive: true }); writeFileSync(path, '用户给的'); rig.b.grant(id, path); return { id, name, kind: 'doc' as const }; };
const orders = () => [...rig.w.machines.values()].flatMap((m) => m.job ? [m.job.order] : []);
const last = (title: string) => orders().filter((o) => o.id.startsWith(`${rig.task(title)!.id}-`)).sort((a, b) => a.id < b.id ? -1 : 1).at(-1)!;
const ALLOWED = 'Edit the work folder copies of “甲.docx” in place and save under the same names. The user already approved overwriting “甲.docx”. Do not ask again.';
const from = (...names: string[]) => names.map((name) => ({ name, from: 'user' }));
async function edit(title: string, makes: string, names: string[], text = '日期改成 8 号') {
  await tell(rig, asked, '改这份', [{ tasks: [make('a', title, makes, text, from(...names))] }], undefined, names.map(given));
  await rig.until(() => orders().some((o) => rig.task(title) && o.id.startsWith(`${rig.task(title)!.id}-`)));
}
test('Allow overwriting only the supplied file selected for editing', async () => {
  rig = await Rig.make(1, {}, 'zh');
  await edit('改甲', '甲.docx', ['甲.docx', '样子.xlsx']);
  expect([last('改甲').files, last('改甲').previous]).toEqual([['样子.xlsx'], null]);
  expect(last('改甲').text).toContain(ALLOWED);
  expect(last('改甲').text).not.toContain('退回重做');
  await rig.until(rig.is('改甲', 'done'));
  expect(reviews().at(-1)).not.toContain('already approved overwriting');
});
test('Ask before saving supplied files under new names', async () => {
  rig = await Rig.make(1, {}, 'zh');
  await edit('翻译甲', '甲英文.docx', ['甲.docx']);
  expect(last('翻译甲').files).toEqual(['甲.docx']);
  expect(last('翻译甲').text).not.toContain('already approved overwriting');
});
test('Preserve edit permission across retries and revisions', async () => {
  rig = await Rig.make(2, {}, 'zh');
  rig.w.speed = 0;
  await edit('改甲', '甲.docx', ['甲.docx']);
  const respond = fake.answer;
  vi.spyOn(fake, 'answer').mockImplementation((q) => {
    if (q.tools[0]?.function.name !== 'verdict') return respond(q);
    rig.w.speed = 0;
    return respond({ ...q, messages: [q.messages[0]!, { role: 'user', content: '交上来的成品：永远不对' }] });
  });
  rig.w.speed = 15;
  await rig.until(() => last('改甲').id.endsWith('-2'));
  expect(last('改甲')).toMatchObject({ files: [], previous: { files: ['甲.docx'] } });
  expect(last('改甲').text).toContain(ALLOWED);
  rig.w.breakMachine(rig.task('改甲')!.computer!, 'failed');
  await rig.until(() => orders().some((o) => o.id === `${rig.task('改甲')!.id}-3`));
  expect(last('改甲')).toMatchObject({ files: [], previous: null });
  expect(last('改甲').text).toContain(ALLOWED);
});
test('Hide guest paths while preserving approval text', async () => {
  rig = await Rig.make(2, {}, 'zh');
  rig.w.question = '是否允许覆盖 /home/user/work/甲.docx？都放在 /home/user/work/ 里。';
  const t = await rig.add('做问一句', '问一句');
  await rig.until(rig.is('问一句', 'asking'));
  expect(t.question?.text).toBe('是否允许覆盖 甲.docx？都放在工作文件夹里。');
  rig.w.question = '要覆盖 /home/user/work/甲.docx，可以吗？';
  const b = await rig.add('做发邮件', '发邮件');
  await rig.until(rig.is('发邮件', 'asking'));
  expect(b.question?.text).toBe('要覆盖 /home/user/work/甲.docx，可以吗？');
});

test('Exclude computer names from numeric requirements', async () => {
  const list = [{ name: '办公 1' }, { name: '办公 2' }];
  expect(numbers(nameless('写 3 份，写完把办公 2、办公1 关了，办公 12 留着', list))).toEqual(['3', '12']);
  rig = await Rig.make(2, {}, 'zh');
  await say('写份放假通知，写完把办公 2 关了', [{ tasks: [make('a', '写放假通知', '放假通知.docx', '写放假通知')], power: [off('办公 2')] }]);
  expect(asked).toHaveLength(1);
});
