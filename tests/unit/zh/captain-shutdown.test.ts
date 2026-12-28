import { expect, test } from 'vitest';
import { shutdownRequest, type PlanAsk } from '../../../src/backend/boss/boss.ts';
const ask = (text: string, to: string | null = null, on = ['办公 1', '办公 2']): PlanAsk => ({ text, files: [], to, about: null, before: [], computers: on.map((name) => ({ name, state: '开着', doing: null })), room: { computers: 1, memory: 6 }, tasks: [] });

const yes = [
  '关机', '关了', '把电脑关了',
  '把办公 1 关了', '把办公 1 关机', '把办公1关了',
  '办公 1 关机吧', '办公 1 可以关了', '关掉办公 1',
  '关闭办公 1。', '把办公 1 关掉吧', '两台都关了',
  '两台都关了吧', '把两台电脑都关了', '两台电脑都关掉',
  '都关了', '都关掉吧', '全关了',
  '全部关机', '把电脑都关了', '所有电脑都关机',
  '关一下办公 1', '办公 1 关一下', '把办公 1 关一下',
  '帮我关机', '请关机', '电脑关了吧',
  '用完了，关机吧', '没事了，关机', '不用了，把办公 1 关了',
  '不做了，关机', '现在不需要办公 1 了，关了吧', '先把办公 1 关了，省点内存',
  '省点内存，把闲着的电脑关了', '把没在用的电脑关掉', '把空着的那台关了',
  '把不用的电脑关了', '关机，谢谢', '麻烦关一下机',
  '关下机', '停掉办公 1', '把办公 1 停了',
  '办公 1 不用了，删掉', '把办公 1 删了', '删除办公 1',
  '把办公 1 删掉', '删掉这台电脑', '把办公 1 和办公 2 都关了',
  '关掉办公 1 和办公 2', '办公 1、办公 2 都关了', '把办公 1 关了，别关办公 2',
  '写完就关机', '查完天气把办公 1 关了', '能把办公 1 关了吗？',
  '可以把办公 1 关了吗', '你把办公 1 关了吧', '你帮我把电脑关了',
  '我要关机', '我想把办公 1 关了', '把它关了',
  '关了它', '把这台关了', '这台关了吧',
  '那台关了', '把刚才那台关了',
];

const no = [
  '打开浏览器，关了它', '把浏览器关了', '把弹窗关掉',
  '关掉那个网页', '写一份“关机”的说明', '查一下怎么关机',
  '办公 1 怎么关机？', '不要关机', '别关办公 1',
  '先不关', '写一个通知：下班后请关机', '通知写：离开时关了电脑',
  '写一句提醒，下班前关闭电脑', '帮我写一份停电通知，内容是今晚八点停电，请提前关机，谢谢', '翻译一下：今晚停电，请大家关机',
  '把这句翻成英文，关机', '写个脚本让服务器自动关机', '如果做完了，关机',
  '告诉我什么时候关机', '把声音关了', '关了灯再走',
  '做一张海报，写上节约用电，下班关机', '把办公 1 上的文件删了', '把会议取消，关了',
  '办公 1 不关机', '别关机', '不删办公 1',
  '停掉办公 1 的任务', '把办公 1 里的照片删了', '把办公 1 中的邮件删了',
  '把办公 1 关掉的网页打开', '电脑关机了吗？', '关闭办公 1 的 Wi-Fi',
  '请关掉这台电脑的自动更新',
];

test.each(yes)('Recognize shutdown and deletion requests in %s', text => {
  for (const to of [null, '办公 1']) expect(shutdownRequest(ask(text, to), '办公 1')).toBe(/删|delete|remove/.test(text) ? 'delete' : 'off');
});
test.each([...no, '把办公 2 关了', '关掉办公 2，办公 1 留着', '把办公 2 关了吧', '别删除办公 1', '关掉办公 1 的窗口', '关掉办公 1 的网页'])('Ignore unrelated shutdown requests in %s', text => {
  for (const to of [null, '办公 1']) expect(shutdownRequest(ask(text, to), '办公 1')).toBeNull();
});
test('Match full names when two computers share a prefix', () => {
  const q = ask('把办公 10 关了', null, ['办公 1', '办公 10']);
  expect(shutdownRequest(q, '办公 1')).toBeNull();
  expect(shutdownRequest(q, '办公 10')).toBe('off');
  expect(shutdownRequest(ask('把办公 1 关了，别关办公 2'), '办公 2')).toBeNull();
  expect(shutdownRequest(ask('把办公 1 和办公 2 都关了'), '办公 2')).toBe('off');
});
