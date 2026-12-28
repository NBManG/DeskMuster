import { directQuestion, scriptedQuestion } from './words-zh.ts';
import type { State } from '../../src/contract/index.ts';

export function waits(state: State, prepared: RegExp[], since = 0): string {
  const { tasks, talk, computers, thinking } = state;
  for (const t of tasks) if (t.state === 'asking' && !(t.question?.kind === 'ask' && prepared.some((r) => r.test(t.question?.text ?? '')))) return `${t.title}: ${t.question?.text ?? ''}`;
  const asked = talk.slice(since).find((m) => m.from === 'boss' && !m.asks
    && !/needs your input/i.test(m.text) && !scriptedQuestion.test(m.text)
    && (/\?|tell me/i.test(m.text) || directQuestion.test(m.text)));
  if (asked) return asked.text;
  const moving = thinking || tasks.some((t) => t.state === 'working' || t.state === 'asking') || computers.some((c) => c.state === 'starting' || c.state === 'downloading');
  return moving || (tasks.length > 0 && tasks.every((t) => t.state === 'done')) ? '' : 'No task is running';
}
