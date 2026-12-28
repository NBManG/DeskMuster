import { expect, test } from 'vitest';
import { shutdownRequest, type PlanAsk } from '../../src/backend/boss/boss.ts';
import { computerState } from '../../src/backend/boss/states-zh.ts';
const ask = (text: string, to: string | null = null, on = ['Office 1', 'Office 2']): PlanAsk => ({ text, files: [], to, about: null, before: [], computers: on.map((name) => ({ name, state: computerState.on, doing: null })), room: { computers: 1, memory: 6 }, tasks: [] });

const yes = [
  'shut down', 'Shut down Office 1', 'shut Office 1 down',
  'turn off Office 1', 'turn off all computers', 'turn off all the computers',
  'shut them all down', 'shut everything down', 'power off both',
  'turn off both computers', 'Please shut down Office 1.', 'please turn it off',
  'turn it off', 'shut it down', "I'm done, shut down Office 1",
  "I'm done. Shut down the computer.", 'shut down the computer please', 'shut down the idle computers',
  'can you shut down Office 1?', 'delete Office 1', 'remove Office 1',
  'close Office 1', 'stop Office 1',
];

const no = [
  'write a sign that says please shut down', 'write a notice: at 6 pm, turn off the computer', 'how do I shut down Office 1',
  "don't shut down Office 1", 'translate: turn off the computer', 'delete the email on Office 1',
  'is Office 1 shut down?',
];

test.each(yes)('Recognize shutdown and deletion requests in %s', text => {
  for (const to of [null, 'Office 1']) expect(shutdownRequest(ask(text, to), 'Office 1')).toBe(/delete|remove/.test(text) ? 'delete' : 'off');
});
test.each([...no, 'shut down Office 2', 'close the window on Office 1'])('Ignore unrelated shutdown requests in %s', text => {
  for (const to of [null, 'Office 1']) expect(shutdownRequest(ask(text, to), 'Office 1')).toBeNull();
});
test('Match full names when two computers share a prefix', () => {
  const q = ask('Shut down Office 10', null, ['Office 1', 'Office 10']);
  expect(shutdownRequest(q, 'Office 1')).toBeNull();
  expect(shutdownRequest(q, 'Office 10')).toBe('off');
  expect(shutdownRequest(ask('Shut down Office 1'), 'Office 2')).toBeNull();
  expect(shutdownRequest(ask('Shut down Office 1 and Office 2'), 'Office 2')).toBe('off');
});
