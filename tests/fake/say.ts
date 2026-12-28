import { vi } from 'vitest';
import type { Attachment } from '../../src/contract/index.ts';
import type { Plan } from '../../src/backend/boss/boss.ts';
import * as fake from './model.ts';
import type { Rig } from './start.ts';

export type Give = Partial<Plan>;
export type Change = Plan['changes'][number]['do'];
type New = Plan['tasks'][number];
export const change = (task: string, what: Change, text = '', computer = '') => ({ task, do: what, computer, text });
export const make = (key: string, title: string, file: string, text: string, files: New['files'] = [], more: Partial<New> = {}): New =>
  ({ key, title, short: title, brief: '', text, files, after: [], makes: [file], gives: [], follows: '', until: '', budget: 0, rules: ['Follow the instructions'], computer: '', ask: '', ...more });

export async function tell(rig: Rig, asked: string[], text: string, give: Give[], about?: string, files: Attachment[] = []): Promise<string> {
  const respond = fake.answer, before = rig.b.state.talk.length;
  let k = 0;
  asked.length = 0;
  const mock = vi.spyOn(fake, 'answer').mockImplementation((q) => {
    if (q.tools[0]?.function.name !== 'arrange') return respond(q);
    asked.push(String(q.messages.at(-1)?.content));
    const args = { computers: [], tasks: [], changes: [], power: [], say: 'OK, I’ll get started.', ...give[Math.min(k++, give.length - 1)] };
    return { choices: [{ message: { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'arrange', arguments: JSON.stringify(args) } }] } }] };
  });
  await rig.tell(text, { files, ...(about ? { task: about } : {}) });
  const last = () => rig.b.state.talk.slice(before).filter((m) => m.from === 'boss').map((m) => m.text).find((t) => give.some(reply => reply.say && t.startsWith(reply.say)) || t.startsWith('OK') || t.startsWith('It') || t.startsWith('“') || t.startsWith('Office'));
  await rig.until(() => last() !== undefined);
  mock.mockRestore();
  return last() as string;
}
