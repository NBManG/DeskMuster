import { emptyCache, initialCatalogs, type Cache } from '../catalog.ts';
import type { ComputerId, FileId, Message, State, Step, Task, TaskFile, TaskId, Trouble } from '../../contract/index.ts';
import type { Journal } from '../boss/core.ts';
import type { HandsQuestion } from '../hands/index.ts';
import type { Display } from '../machines/index.ts';
import { DEFAULT_MODEL, PROVIDERS, choicesFor } from '../models.ts';
import type { No } from './refusal.ts';
import { Store, type Items } from './store.ts';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export type Input = { name: string; user: FileId } | { name: string; task: TaskId };

export interface Attempt {
  aside?: string[];
  id: string;
  computer: ComputerId;
  began: boolean;
  keeps: boolean;
  paused: boolean;
  touched?: string;
  shots?: { name: string; kept?: boolean }[];
  allow?: number;
  hints?: string[];
}
export type Asking =
  | { kind: 'hands'; question: HandsQuestion }
  | { kind: 'watch' }
  | { kind: 'accept'; unchecked?: boolean; twice?: boolean }
  | { kind: 'gone' }
  | { kind: 'first' }
  | { kind: 'computer' }
  | { kind: 'failed' | 'limit' | 'again' }
  | { kind: 'lost' };

export interface Listed { name: string; size: number; changed?: number }
export interface Job {
  task: Task;
  /** Only a single task may receive the entire request verbatim. */
  original?: string;
  text: string;
  short: string;
  inputs: Input[];
  makes: string[];
  pin: ComputerId | null;
  after: TaskId[];
  follows?: TaskId | undefined;
  where?: ComputerId;
  said?: string | undefined;
  kept?: string | undefined;
  allow?: number | undefined;
  opened?: string | undefined;
  learns?: TaskId[];
  sends?: { trip: string; what: string; at: number }[];
  had?: Listed[];
  here?: { computer: ComputerId; since: number; trip: string; files?: Listed[] };
  retold?: string | undefined;
  plain?: boolean;
  notes?: string[];
  created?: { id: ComputerId; name: string }[];
  doubled?: string | undefined;
  showed?: boolean;
  run?: { fails: number; fine: number; looks: number; told: string[]; ending?: 'you' | 'reached'; shot?: string; watched: number; pendingLook?: { calls: number; usd: number }; asked?: number; step: { calls: number; usd: number } };
  did?: number;
  blind?: { n: number; told: boolean };
  first?: string | undefined;
  tries: number;
  attempt: Attempt | null;
  back: number;
  reasons: string[];
  submitted: string | null;
  noes?: No[] | undefined;
  brushed?: boolean | undefined;
  handed?: string | undefined;
  accepted?: boolean;
  touched?: boolean;
  limit: { calls: number; usd: number };
  // Match the buttons shown when the question was asked. Older records default to Chinese.
  asking: (Asking & { language?: State['settings']['language'] }) | null;
  hints: string[];
  busy: number[];
  past: Step[];
  held?: number;
}
export interface OrderLine {
  text: string; files: { id: FileId; name: string }[]; to: ComputerId | null; about: TaskId | null;
  before?: Misc['heard']; journal?: Journal; report?: string;
  created?: Job['created'];
  attached?: { task: TaskId; names: string[] | null }[];
}
export type Chore = (
  | (OrderLine & { id: string; kind: 'plan'; extra?: OrderLine[] })
  | { id: string; kind: 'review'; task: TaskId; attempt: string }
  | { id: string; kind: 'round'; task: TaskId; attempt: string }
  | { id: string; kind: 'reply'; task: TaskId; attempt: string; question: HandsQuestion }
) & {
  /** Carry spending across rounds and backend restarts. */
  retry?: { n: number; calls: number; usd: number };
};

export interface Misc {
  firstModel?: boolean;
  // Version 0.1.5 saved a default even though users had no switch. Honor only explicit choices.
  choseUpdates?: boolean;
  ids: number;
  relay: number | null;
  closed: boolean;
  seen: Record<ComputerId, number>;
  made: ComputerId[];
  removing: ComputerId[];
  picked?: { id: FileId; path: string }[];
  recovered?: ComputerId[];
  given: { id: FileId; name: string }[];
  // Only user messages and captain replies belong in the planning history.
  heard: { from: 'user' | 'boss'; text: string }[];
  notes: Record<ComputerId, string[]>;
  display: Display;
  allDoneAt: number;
}

export function blank(kept: Partial<State> = {}): State {
  const providers = PROVIDERS.map(({ id, name }) => ({ id, name, key: null, state: 'none' as const, ...kept.providers?.find((p) => p.id === id) }));
  return {
    demo: null, trouble: null as Trouble | null, thinking: false,
    models: { boss: DEFAULT_MODEL, hands: DEFAULT_MODEL }, memory: { total: 0, others: 0 }, computers: [], headline: null,
    settings: { language: process.env.DESKMUSTER_LANGUAGE === 'en' ? 'en' : 'zh', theme: 'system', autoUpdate: false },
    ...kept, providers, catalogs: initialCatalogs(), choices: choicesFor(providers.filter((p) => p.state !== 'none').map((p) => p.id), kept.models), tasks: [], talk: [],
  };
}

export class Book {
  readonly state: State;
  readonly catalog: Cache;
  readonly jobs = new Map<TaskId, Job>();
  readonly gone = new Map<TaskId, Job>();
  chores: Chore[] = [];
  misc: Misc = { ids: 0, relay: null, closed: true, seen: {}, made: [], removing: [], given: [], heard: [], notes: {}, display: { width: 2560, height: 1440, scale: 1.5 }, allDoneAt: 0 };
  readonly #store: Store;
  readonly broken: string | null;
  readonly fresh: boolean;

  constructor(folder: string) {
    this.#store = new Store(folder);
    this.broken = this.#store.broken;
    let all: Items;
    try { all = this.#store.read(); } catch (e) { this.#store.close(); throw e; }
    this.fresh = all.size === 0;
    const get = <T>(key: string, otherwise: T): T => (all.get(key) as T | undefined) ?? otherwise;
    const order = get<TaskId[]>('order', []);
    for (const id of order) { const job = all.get(`job/${id}`) as Job | undefined; if (job) this.jobs.set(id, job); }
    for (const id of get<TaskId[]>('gone', [])) { const job = all.get(`gone/${id}`) as Job | undefined; if (job) this.gone.set(id, job); }
    this.misc = { ...this.misc, ...get<Partial<Misc>>('misc', {}) };
    this.misc.ids = Math.max(this.misc.ids, taken(folder));
    this.chores = get('chores', []);
    this.catalog = get('catalog', emptyCache());
    this.state = {
      ...blank(get<Partial<State>>('state', {})),
      tasks: order.flatMap((id) => this.jobs.get(id)?.task ?? []),
      cancelled: [...this.gone.values()].map((j) => j.task),
      talk: recent(get<Message[]>('talk', [])),
    };
    if (!this.misc.choseUpdates) this.state.settings.autoUpdate = false;
  }

  save(): void {
    const { computers, headline, models, providers, settings, memory } = this.state;
    const all: Items = new Map<string, unknown>([
      ['state', { computers, headline, models, providers, settings, memory }],
      ['catalog', this.catalog], ['order', this.state.tasks.map((t) => t.id)], ['talk', this.state.talk], ['misc', this.misc], ['chores', this.chores],
    ]);
    for (const t of this.state.tasks) all.set(`job/${t.id}`, this.jobs.get(t.id));
    if (this.gone.size) all.set('gone', [...this.gone.keys()]);
    for (const [id, job] of this.gone) all.set(`gone/${id}`, job);
    this.#store.save(all);
  }
  close(): void { this.#store.close(); }

  id(kind: string): string { this.misc.ids += 1; return `${kind}-${this.misc.ids}`; }
}

export function recent(talk: Message[]): Message[] {
  let left = 2_000_000, from = talk.length;
  while (from > 0 && talk.length - from < 2000) {
    const m = talk[from - 1] as Message;
    left -= m.text.length + (m.files?.reduce((n, f) => n + f.name.length + f.id.length + 48, 0) ?? 0);
    if (left < 0) break;
    from -= 1;
  }
  return from ? talk.slice(from) : talk;
}

function taken(folder: string): number {
  let most = 0;
  const see = (text: string) => { most = Math.max(most, Number(text)); };
  for (const [where, name] of [['machines', /^pc-(\d+)$/], ['tasks', /^t-(\d+)$/], ['media', /^t-(\d+)$/], ['out', /^t-(\d+)$/]] as const) {
    let names: string[] = [];
    try { names = readdirSync(join(folder, where)); } catch { /* No previous IDs to recover. */ }
    for (const n of names) { const [, k] = name.exec(n) ?? []; if (k) see(k); }
  }
  try { for (const [, k] of readFileSync(join(folder, 'ledger.jsonl'), 'utf8').matchAll(/"task":"(?:boss\/)?[a-z]+-(\d{1,15})"/g)) if (k) see(k); } catch { /* No previous IDs to recover. */ }
  return most;
}

export const LIMIT = { calls: 150, usd: 1 };
export const STEADY = { calls: 5000, usd: 5 };

export function newJob(id: TaskId, more: Pick<Task, 'title' | 'brief' | 'rules'> & Pick<Job, 'text' | 'short' | 'inputs' | 'makes' | 'after'> & { pin: ComputerId | null; files: TaskFile[]; first?: string | undefined; follows?: TaskId | undefined; learns?: TaskId[]; leaves?: Task['leaves']; until?: string | undefined; usd?: number; plain?: boolean; notes?: string[] }): Job {
  const { title, brief, rules, files, leaves = ['file'], until, usd = STEADY.usd, ...rest } = more;
  return {
    task: { id, title, brief, leaves, rules, computer: rest.pin, files, state: 'queued', kind: 'work', waitsFor: null, line: '', steps: [], question: null, redo: null, finishedAt: null, result: null, ...(until ? { steady: { until, trips: 0, before: 0, far: '', looked: null, usd: 0, stopAt: usd } } : {}) },
    ...rest, ...(until ? { run: { fails: 0, fine: 0, looks: 0, told: [], watched: 0, step: { calls: STEADY.calls, usd } } } : {}), tries: 0, attempt: null, back: 0, reasons: [], submitted: null, limit: until ? { calls: STEADY.calls, usd } : { ...LIMIT }, asking: null, hints: [], busy: [], past: [],
  };
}
