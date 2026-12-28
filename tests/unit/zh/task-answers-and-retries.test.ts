import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { say, words } from '../../../src/backend/real/words.ts';
import { textIn } from '../../../src/text/index.ts';
import { Rig } from '../../fake/start.ts';

vi.mock('react', async (original) => ({ ...await original<typeof import('react')>(), useSyncExternalStore: (_s: unknown, read: () => unknown) => read() }));
let rig: Rig;
beforeEach(() => {
  vi.stubGlobal('window', { deskmuster: {} });
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.stubGlobal('localStorage', { getItem: () => null });
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllGlobals(); await rig?.end(); });

test('Support all four answer button sets', () => {
  expect(say.accept).toEqual(['就这样收下', '再改一次', '不做了']);
  expect(say.allow).toEqual(['可以', '不可以']);
  expect(say.goOn).toEqual(['接着做', '不做了']);
  expect(say.gone).toEqual(['照样做', '不做了']);
});

test('Explain that assigned work waits for handback', async () => {
  rig = await Rig.make(1, {}, 'zh');
  const pc = rig.b.state.computers[0]!;
  await rig.b.call('takeOver', { computer: pc.id });
  const t = await rig.add('做通知', '通知');
  await rig.b.call('assign', { task: t.id, computer: pc.id });
  expect(rig.b.state.headline?.text).toMatch(/交还.*做/);
  expect(rig.b.state.headline?.text).not.toContain('现在就做');
});

test('Disconnect and submission wording', () => {
  expect(say.lost('办公 1', true)).toBe('办公 1 已经三分钟没有响应。点“再做一次”，会重启这台电脑，从头做。点“不做了”，也会重启它。');
  expect(say.lost('办公 1', false)).toBe('办公 1 没有响应。点“再做一次”，会重启这台电脑，从头做。点“不做了”，也会重启它。');
});
function question(found: object): string {
  return execFileSync('python3', ['-B', '-c', 'import json, sys, guard; print(guard.question(json.load(sys.stdin)))'],
    { cwd: 'guest', encoding: 'utf8', input: JSON.stringify(found) }).trim();
}
const shop = { title: '商城', url: 'http://a/p' };
test.each([
  [question({ ...shop, kind: 'pay', label: '提交订单', amounts: ['¥72.00'] }), '在“商城”（http://a/p）上点“提交订单”，页面上的金额是 ¥72.00'],
  [question({ ...shop, kind: 'unknown' }), '在“商城”（http://a/p）上操作，但看不清会点到什么，可能涉及付款、发送、登录或删除'],
  [question({ kind: 'send', target: 'http://x/b', label: '……' }), '把内容发到 http://x/b。命令是：……'],
  ['“提交订单”（http://a/p）', '“提交订单”（http://a/p）'],
  [question({ title: '标题', url: 'http://a/p', kind: 'send', enter: true, ctrl: false }), '在“标题”（http://a/p）上按回车'],
  ['要在网页“停车登记”（https://a.example/p）上点“提交”，金额 ¥20，这一步属于付钱。可以吗？', '在网页“停车登记”（https://a.example/p）上点“提交”，金额 ¥20'],
  ['要往外发送内容，发到 a.example。可以吗？命令是：curl -d x https://a.example', '往外发送内容，发到 a.example。命令是：curl -d x https://a.example'],
  ['要在这台电脑上点“发送”，这一步属于对外发送。可以吗？', '在这台电脑上点“发送”'],
  ['“提交”（https://a.example/p）', '“提交”（https://a.example/p）'],
  ['“提交”（https://a.example/p），网页弹过框，可能已经交了', '“提交”（https://a.example/p），网页弹过框，可能已经交了'],
])('Detect possible submission in %s', (what, seen) => { expect(say.submitted(what)).toBe(`上次可能已经做过这一步：${seen}。再做一次可能会重复，还要做吗？`); });

test('Space mixed-language names in Chinese messages', () => {
  expect(say.assigned('校对', { computer: 'Work', state: 'on', behind: null, held: false })).toBe('“校对”派给 Work 了，现在就做。');
  expect(say.told('办公 1')).toBe('好，已经告诉办公 1 了。');
  expect(textIn('zh').sure.remove('3D')).toBe('删除 3D？');
});

test('Translate Chinese keyboard shortcuts for English submission warnings', () => {
  const w = words('en');
  for (const key of ['', ' Ctrl+', ' Shift+']) expect(w.submitted(`按${key}回车（Chat）`)).toContain(`press ${key.trim()}Enter (Chat).`);
});
