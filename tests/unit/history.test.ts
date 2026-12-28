import { expect, test } from 'vitest';
import type { Message, Task } from '../../src/contract/index.ts';
import { historyOf, statusOf } from '../../src/ui/history.ts';

const task = (id: string, more: Partial<Task> = {}): Task => ({
  id, kind: 'work', title: id, brief: id, state: 'queued', computer: null, waitsFor: null,
  line: '', steps: [], files: [], rules: [], question: null, redo: null, finishedAt: null, result: null, ...more,
});
const message = (id: string, text: string, more: Partial<Message> = {}): Message => ({ id, text, from: 'boss', asks: null, to: null, ...more });
test('Update one card per task and preserve extra replies', () => {
  const ms = [message('m-1', 'Please do this', { from: 'user' }), message('m-3', 'Assigned. One more computer needed.', { cards: ['t-2'], skip: 10 }),
    message('m-4', 'Pay now?', { questionFor: 't-2' }), message('m-5', 'No', { from: 'user', answerFor: 't-2' }),
    message('m-6', 'Finished', { folded: ['t-2'] })];
  const rows = historyOf(ms, [task('t-2')]);
  expect(rows.map(r => r.key)).toEqual(['m-1', 'm-3', 't-2']);
  expect(rows[1]?.message?.text).toBe('One more computer needed.');
  expect(rows[2]?.replies.map(m => m.text)).toEqual(['Pay now?', 'No']);
  expect(historyOf(ms, []).map(r => r.message?.text)).toEqual(ms.map(m => m.text));
});
test('Keep old cards in dispatch order after reordering or cancellation', () => {
  const ms = [message('m-1', 'First task'), message('m-3', 'Assigned.'), message('m-5', 'Other task'), message('m-7', 'Done.')];
  const rows = historyOf(ms, [task('t-6'), task('t-2', { state: 'cancelled' })]);
  expect(rows.map(r => r.key)).toEqual(['m-1', 'm-3', 't-2', 'm-5', 'm-7', 't-6']);
  expect(rows.filter(r => r.message).map(r => r.message)).toEqual(ms);
});
test('Distinguish declined, blocked and completed tasks', () => {
  expect(statusOf(task('a', { state: 'done', steps: [{ state: 'todo', text: 'Payment', note: 'Skipped the step you declined' }] }))).toBe('ended');
  expect(statusOf(task('b', { state: 'asking', question: { kind: 'failed', text: 'Disconnected', options: [] } }))).toBe('failed');
  expect(statusOf(task('c', { state: 'done' }))).toBe('done');
});

test('Space timestamps and deduplicate cards across 2000 messages', () => {
  const tasks = Array.from({ length: 300 }, (_, i) => task('t-' + i));
  const ms = Array.from({ length: 2000 }, (_, i) => message('m-' + i, 'Message', { at: 100 + i * 1000 + (i >= 1000 ? 3600000 : 0), cards: ['t-' + i % 300] }));
  const all = historyOf(ms, tasks);
  expect(all).toHaveLength(2300);
  expect(all.filter(r => r.when)).toHaveLength(1);
  expect(new Set(all.map(r => r.key)).size).toBe(2300);
});
