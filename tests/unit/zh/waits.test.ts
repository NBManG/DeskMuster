import { expect, test } from 'vitest';
import type { State } from '../../../src/contract/index.ts';
import { waits } from '../../windows/waits.ts';

const at = (tasks: object[], says: object[] = [], more: object = {}): State => ({ thinking: false, computers: [{ state: 'on' }], tasks, talk: says.map((m) => ({ from: 'boss', asks: null, ...m })), ...more }) as unknown as State;
const queued = { title: '名单', state: 'queued', question: null }, working = { ...queued, state: 'working' };
const asks = (text: string, kind = 'ask') => ({ title: '通知', state: 'asking', question: { kind, text, options: [] } });

test('Detect unexpected captain questions about capacity and contacts', () => {
  expect(waits(at([queued], [{ text: '按每台 3 GB 只够开一台。要我先开一台，还是把配置降下来开两台？' }], { computers: [] }), [])).toContain('先开一台');
  expect(waits(at([working], [{ text: '还差联系人和分机号，你告诉我，我再补进去。' }]), [])).toContain('联系人');
});
test('Ignore scripted questions and flag retries', () => {
  const said = [{ text: '“通知”有个问题要你决定。联系人写谁？', asks: 't-1' }];
  expect(waits(at([asks('联系人写谁？')], said), [/联系人/])).toBe('');
  expect(waits(at([asks('联系人写谁？')], said), [])).toContain('联系人写谁');
  expect(waits(at([asks('联系人那边连不上', 'failed')], said), [/联系人/])).toContain('连不上');
  expect(waits(at([working], [{ text: '通知有个问题要你定。联系人写谁？' }]), [/联系人/])).toBe('');
  expect(waits(at([working], [{ text: '“通知”有个问题要你决定。联系人写谁？' }]), [/联系人/])).toBe('');
});
