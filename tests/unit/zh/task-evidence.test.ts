import { expect, test } from 'vitest';
import { submissions } from '../../fake/submissions.ts';
import { judge, type Left, type ReviewAsk, type Verdict } from '../../../src/backend/boss/boss.ts';
import { compare } from '../../../src/backend/real/sights.ts';

const page = (text: string, more: object = {}) => ({ url: 'http://park.example/mine', title: '我的登记', text, cut: false, fields: [], ...more });
const left = (more: Partial<Left> = {}): Left => ({ gives: ['deed'], said: '都登记好了。', steps: [], page: page('粤A11111 登记成功'), before: [], sends: [{ trip: 1, what: '提交' }], files: null, shots: [], ...more });
const ask = (l: Left, more: Partial<ReviewAsk> = {}): ReviewAsk => ({ text: '在 http://park.example 登记粤A11111', rules: ['粤A11111 登记成功'], given: [], made: [], before: [], left: l, ...more });
const right = (more: object = {}): Verdict => ({ working: '', checks: [{ rule: '登记成功', n: 1, found: '看到了', is: 'right', main: true, quotes: ['粤A11111 登记成功'], shot: 0, ...more }], result: 'pass', wrong: '', say: '', options: [], summary: '登记上了', unsure: '' });
const result = (l: Left, v = right(), more: Partial<ReviewAsk> = {}) => judge(ask(l, more), l, v).result;

test('Recognize Chinese registration evidence', () => {
  expect(result(left(), right({ quotes: ['粤A11111  登记成功。'] }))).toBe('pass');
  expect(result(left({ page: page('设置', { fields: [{ name: '语言', value: '中文' }] }) }), right({ quotes: ['语言：中文'] }))).toBe('pass');
});

test.each(submissions.zh)('Require more than form fields for an uncertain Chinese submission (case %#)', suffix => {
  const uncertain = left({
    sends: [{ trip: 1, what: '“提交”（http://park.example/mine）' + suffix }],
    page: page('登记', { fields: [{ name: '车牌', value: '粤A11111' }] }),
  });
  expect(result(uncertain, right({ quotes: ['车牌：粤A11111'] }))).toBe('show');
});

test('Distinguish Chinese requests to sort and delete files', () => {
  const lost = left({ files: compare([{ name: '原件.txt', size: 1 }], []) });
  expect(judge(ask(lost, { text: '把文件按类型归档' }), lost, right())).toMatchObject({ result: 'send_back', say: '少了 1 个文件' });
  expect(result(lost, right(), { text: '删除旧文件' })).toBe('pass');
});
