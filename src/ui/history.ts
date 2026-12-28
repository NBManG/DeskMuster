import type { Message, Task } from '../contract/index.ts';

export type Status = 'run' | 'queued' | 'ask' | 'failed' | 'done' | 'stopped' | 'ended' | 'cancel';
export function statusOf(t: Task): Status {
  if (t.state === 'asking') return t.question?.kind === 'failed' ? 'failed' : 'ask';
  if (t.state === 'cancelled') return 'cancel';
  if (t.state === 'working') return 'run';
  if (t.state === 'queued') return 'queued';
  if (t.result?.omitted || t.steps.some(s => s.state === 'todo' && s.note)) return 'ended';
  return t.steady && t.result?.stopped !== false ? 'stopped' : 'done';
}

export interface Row {
  key: string;
  task?: Task;
  message?: Message;
  replies: Message[];
  when?: number;
}
const seq = (id: string) => Number(/^\w+-(\d+)$/.exec(id)?.[1] ?? Infinity);

/** Older records share a counter for tasks and messages. Queue order can change after assignment. */
export function historyOf(talk: Message[], tasks: Task[]): Row[] {
  const cards = new Map<string, Row>();
  for (const task of tasks) if (task.kind === 'work') cards.set(task.id, { key: task.id, task, replies: [] });
  const linked = new Set(talk.flatMap(m => m.cards ?? []));
  const other = [...cards.keys()].filter(id => !linked.has(id)).sort((a, b) => seq(a) - seq(b));
  const rows: Row[] = [], placed = new Set<string>();
  let last = 0, next = 0;
  const add = (r: Row, at?: number) => {
    if (at) {
      if (last && at - last >= 15 * 60_000) r.when = at;
      last = at;
    }
    rows.push(r);
  };
  const place = (id: string, at?: number) => {
    const r = cards.get(id);
    if (r && !placed.has(id)) { placed.add(id); add(r, at); }
  };
  const earlier = (n: number) => { while (next < other.length && seq(other[next]!) < n) place(other[next++]!); };
  for (const m of talk) {
    if (m.from === 'user') earlier(seq(m.id));
    const pair = cards.get(m.answerFor ?? m.questionFor ?? m.asks ?? '');
    if (pair) pair.replies.push(m);
    else if (!m.folded?.every(id => cards.has(id))) {
      const text = m.skip && m.cards?.every(id => cards.has(id)) ? m.text.slice(m.skip) : m.text;
      if (text || m.files?.length) add({ key: m.id, message: text === m.text ? m : { ...m, text }, replies: [] }, m.at);
    }
    earlier(seq(m.id));
    for (const id of m.cards ?? []) place(id, m.at);
  }
  for (; next < other.length; next++) place(other[next]!);
  return rows;
}
