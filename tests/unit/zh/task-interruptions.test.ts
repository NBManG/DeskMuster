import { afterEach, expect, test, vi } from 'vitest';
import { languageOf } from '../../../src/text/index.ts';
import { fakeParts } from '../../../src/backend/fake/index.ts';
import { Rig } from '../../fake/start.ts';

let rig: Rig;
afterEach(async () => { await rig?.end(); });
const texts = () => rig.b.state.talk.map((m) => m.text);
const starts = (id: string) => rig.w.log.filter((l) => l.startsWith(`start ${id}-`)).length;

test('Use system language initially and preserve saved preferences', async () => {
  for (const locale of ['zh', 'zh-CN', 'zh-Hant-TW', 'ZH_HK']) expect(languageOf(locale)).toBe('zh');
  for (const locale of ['en-US', 'fr', 'ja-JP', 'zhx', '']) expect(languageOf(locale)).toBe('en');
  vi.stubEnv('DESKMUSTER_LANGUAGE', 'en');
  try {
    rig = await Rig.make(0, {}, 'en');
    expect(rig.b.state.settings.language).toBe('en');
    await rig.b.call('setSettings', { language: 'zh' });
    await rig.crash();
    rig.open();
    expect(rig.b.state.settings.language).toBe('zh');
  } finally { vi.unstubAllEnvs(); }
});

test.each([
  ['en', 'zh', 'Allow', true], ['en', 'zh', '可以', false], ['en', 'zh', 'Allow now', false], ['en', 'zh', 'Approve', false],
  ['zh', 'en', '可以', true], ['zh', 'en', 'Allow', false],
] as const)('Match the original approval label after switching from %s to %s with %s', async (from, to, text, allow) => {
  rig = await Rig.make(1, {}, 'zh');
  await rig.b.call('setSettings', { language: from });
  const t = await rig.add('做发邮件', '发邮件');
  await rig.until(rig.is('发邮件', 'asking'));
  expect(t.question?.options).toEqual(from === 'en' ? ['Allow', 'Don’t allow'] : ['可以', '不可以']);
  expect([...rig.w.machines.values()][0]?.job?.order.language).toBe('zh');
  const question = texts().at(-1);
  await rig.b.call('setSettings', { language: to });
  expect(texts().at(-1)).toBe(question);
  if (allow) {
    await rig.crash();
    const { hands } = fakeParts(rig.w.url);
    const joined = vi.spyOn(hands, 'last');
    rig.more = { hands };
    rig.open();
    await rig.until(() => joined.mock.calls.length > 0 && rig.task('发邮件')?.state === 'asking');
    expect(rig.b.state.settings.language).toBe(to);
  }
  await rig.b.call('answer', { task: t.id, text });
  expect(rig.w.log.find(l => l.startsWith(`answer ${t.id}-1 `))).toContain(`"allow":${allow}`);
  expect(texts()).toContain(to === 'en' ? 'OK, I’ll go with that.' : '好，按你说的做。');
});
test('Hide internal failure codes', async () => {
  rig = await Rig.make(1, {}, 'zh');
  await rig.add('做说代号', '说代号');
  await rig.until(rig.is('说代号', 'asking'));
  expect(rig.task('说代号')?.question?.text).toMatch(/^AI 模型没有正常回应.*再做一次/);
  expect(texts().join()).not.toContain('model_http');
});
test('Separate approval commands from questions', async () => {
  rig = await Rig.make(1, {}, 'zh');
  await rig.add('做跑命令', '跑命令');
  await rig.until(rig.is('跑命令', 'asking'));
  expect(rig.task('跑命令')?.question?.text).toBe('要往外发送内容，发到 https://example.com/up。可以吗？');
  expect(rig.task('跑命令')?.question?.command).toContain('curl -F');
  expect(texts().join()).not.toContain('curl');
});
test('Forward clipboard confirmation and errors to the shell', async () => {
  rig = await Rig.make(1, {}, 'zh');
  const pc = rig.b.state.computers[0]!.id;
  await rig.crash();
  const { machines } = fakeParts(rig.w.url);
  const send = vi.spyOn(machines, 'setClipboard').mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('busy'));
  rig.more = { machines }; rig.open();
  rig.w.speed = 0;
  const t = await rig.add('做慢慢写甲', '慢慢写甲');
  await rig.until(() => starts(t.id) === 1);
  expect(await rig.b.call('takeOver', { computer: pc })).toEqual({ ok: true });
  expect(await rig.b.setClipboard(pc, '新字')).toEqual({ ok: true, set: true });
  expect(await rig.b.setClipboard(pc, '再试')).toEqual({ ok: false, why: 'not-now' });
  expect(send).toHaveBeenCalledTimes(2);
});
