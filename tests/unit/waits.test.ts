import { expect, test } from 'vitest';
import type { State } from '../../src/contract/index.ts';
import { waits } from '../windows/waits.ts';

const at = (tasks: object[], says: object[] = [], more: object = {}): State => ({ thinking: false, computers: [{ state: 'on' }], tasks, talk: says.map((m) => ({ from: 'boss', asks: null, ...m })), ...more }) as unknown as State;
const queued = { title: 'Roster', state: 'queued', question: null }, working = { ...queued, state: 'working' }, done = { ...queued, state: 'done' };
const asks = (text: string, kind = 'ask') => ({ title: 'Notice', state: 'asking', question: { kind, text, options: [] } });

test('Detect unexpected captain questions about capacity and contacts', () => {
  expect(waits(at([queued], [{ text: 'At 3 GB each, only one computer will fit. Should I start one now or reduce the memory for both?' }], { computers: [] }), [])).toContain('start one');
  expect(waits(at([working], [{ text: 'Please tell me the contact and extension so I can add them.' }]), [])).toContain('contact');
});
test('Ignore scripted questions and flag retries', () => {
  const said = [{ text: '“Notice” needs your input. Who is the contact?', asks: 't-1' }];
  expect(waits(at([asks('Who is the contact?')], said), [/contact/])).toBe('');
  expect(waits(at([asks('Who is the contact?')], said), [])).toContain('Who is the contact');
  expect(waits(at([asks('I cannot reach the contact', 'failed')], said), [/contact/])).toContain('cannot reach');
  expect(waits(at([working], [{ text: 'Notice needs your input. Who is the contact?' }]), [/contact/])).toBe('');
  expect(waits(at([working], [{ text: '“Notice” needs your input. Who is the contact?' }]), [/contact/])).toBe('');
});
test('Distinguish stalled work from active or completed tasks', () => {
  expect(waits(at([working]), [])).toBe('');
  expect(waits(at([], [], { thinking: true }), [])).toBe('');
  expect(waits(at([queued], [], { computers: [{ state: 'starting' }] }), [])).toBe('');
  expect(waits(at([done], [{ text: 'I checked all three tasks. They’re done.' }]), [])).toBe('');
  expect(waits(at([queued]), [])).toBe('No task is running');
});
