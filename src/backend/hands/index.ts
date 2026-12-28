import type { Agent } from '../machines/index.ts';

/** Each computer runs one task at a time. A stale task ID must never affect its successor. */
export interface Hands {
  now(agent: Agent): Promise<{ job: string; state: JobState } | null>;
  last(agent: Agent): Promise<number>;
  tidy(agent: Agent, names?: string[]): Promise<void>;
  start(agent: Agent, job: Job): Promise<void>;
  hint(agent: Agent, job: string, text: string): Promise<void>;
  pause(agent: Agent, job: string): Promise<'paused' | 'asking'>;
  resume(agent: Agent, job: string, how: { touched: boolean; note: string }): Promise<void>;
  answer(agent: Agent, job: string, question: string, answer: Answer): Promise<void>;
  stop(agent: Agent, job: string): Promise<void>;
  renew(agent: Agent, token: string): Promise<void>;

  /** Resume after the last processed sequence number. Wait for each handler before delivering the next event. */
  watch(agent: Agent, after: number, got: (event: HandsEvent) => void | Promise<void>): () => void;

  /** Modification time in seconds. Older images report only file sizes. */
  files(agent: Agent): Promise<{ name: string; size: number; changed?: number }[]>;
  everywhere(agent: Agent): Promise<{ name: string; size: number; changed?: number }[]>;
  put(agent: Agent, name: string, from: string): Promise<void>;
  fetch(agent: Agent, name: string, to: string): Promise<void>;
  shot(agent: Agent, name: string | null): Promise<Uint8Array>;
  page(agent: Agent): Promise<Page | null>;
  read(agent: Agent, name: string, folder: string): Promise<{ text: string; pictures: string[]; cut: boolean }>;
}

export interface Page { url: string; title: string; text: string; cut: boolean; fields: { name: string; value?: string; checked?: boolean; filled?: boolean }[] }

export type Answer = { text: string } | { allow: boolean; text?: string };

export interface Job {
  id: string;
  language?: 'zh' | 'en';
  text: string;
  /** User inputs are read-only. */
  files: string[];
  previous: { text: string; files: string[]; reason: string } | null;
  look?: boolean;
  steady?: boolean;
  model: { name: string; token: string; points: 'pixels' | 'thousandths' };
}

export type JobState =
  | 'working' | 'pausing' | 'paused' | 'asking' | 'stopping'
  | 'needs-token'
  | 'done' | 'failed' | 'stopped';

export interface HandsQuestion {
  id: string;
  /** An approval covers one action. An ordinary question takes a free-form answer. */
  kind: 'ask' | 'approve';
  text: string;
  command?: string;
  danger: 'pay' | 'send' | 'login' | 'delete' | 'again' | 'unknown' | null;
}

export type HandsEvent = { seq: number; at: number; job: string } & (
  | { type: 'state'; state: Exclude<JobState, 'asking' | 'done' | 'failed'> }
  | { type: 'state'; state: 'asking'; question: HandsQuestion }
  | { type: 'state'; state: 'done'; summary: string }
  /** Ask the relay which budget ran out. */
  | { type: 'state'; state: 'failed'; why: 'budget' | 'model' | 'stuck' | 'unknown'; detail: string }
  | { type: 'plan'; steps: { id: string; text: string; state: 'todo' | 'doing' | 'done' | 'failed' }[] }
  | { type: 'action'; n: number; text: string }
  | { type: 'did'; more: number }
  | { type: 'shot'; name: string }
  | { type: 'trouble'; code: string; count: number }
  | { type: 'submitted'; what: string }
);

export class HandsError extends Error {
  readonly why: 'offline' | 'not-now' | 'not-found' | 'exists' | 'too-big' | 'cannot-read' | 'unknown';
  constructor(why: HandsError['why'], detail = '') { super(`hands: ${why} ${detail}`.trim()); this.why = why; }
}
