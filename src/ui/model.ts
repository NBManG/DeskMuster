/** Keep navigation and drafts separate from backend state. */
import type { Attachment, CallName, Calls, Computer, Fail, Link, Reply, State, Task, Update } from '../contract/index.ts';
import { textIn, type Text } from '../text/index.ts';
import { keep, store } from './store.ts';
import { acted, snap } from './motion.ts';

declare global { interface Window { deskmuster: import('../contract/index.ts').Bridge } }
export const bridge = window.deskmuster;

// Existing questions keep their original language. Check both translations to avoid a second Cancel button.
export function canCancelInAnswer({ question }: Task): boolean {
  return !!question && (question.kind !== 'ask' || question.options.some(o => o === textIn('zh').task.drop || o === textIn('en').task.drop));
}

export type At = { kind: 'all' } | { kind: 'task'; id: string } | { kind: 'computer'; id: string } | { kind: 'results' } | { kind: 'settings' } | { kind: 'usage' };
interface View {
  at: At;
  /** Show the final screenshot instead of a file or answer. */
  shot: boolean;
  narrow: boolean;
  /** Leave undefined to target the computer currently in view. */
  to: string | null | undefined;
  draft: string;
  files: Attachment[];
  talk: boolean;
  replyTo: { id: string; question: Task['question'] } | null;
  create: 'debian' | 'own' | null;
  quitting: boolean;
  fail: Told | null;
  /** Share pending answers between the sidebar and chat. */
  answering: Record<string, string>;
  /** Pending actions keyed by operation, computer and task. */
  acting: Record<string, true>;
  /** Briefly highlight the task the captain just mentioned. */
  lit: string | null;
  moreNext: boolean;
  moreDone: boolean;
  moreOff: boolean;
  /** The captain has spoken since this view opened. */
  heard: boolean;
}

export type Told = Fail | keyof Text['fail'];
export const backend = store<{ state: State | null; link: Link }>({ state: null, link: 'connecting' });
export const view = store<View>({
  at: { kind: 'all' }, shot: false, narrow: localStorage.getItem('narrow') === '1', to: undefined, draft: '', files: [], talk: false, replyTo: null, create: null,
  quitting: false, fail: null, answering: {}, acting: {}, lit: null, moreNext: false, moreDone: false, moreOff: false, heard: false,
});

/** The app waits for the initial state before mounting subscribers. */
export function useB<R>(pick: (s: State) => R): R { return backend.use(({ state }) => pick(state as State)); }
export const now = (): State => backend.get().state as State;
export const taskText = (task: Task, ui: Text): Text => task.language ? textIn(task.language) : ui;
export const useText = (): Text => backend.use(({ state }) => textIn(state?.settings.language ?? bridge.language));

let unlit = 0;
export function connect(): void {
  bridge.onLink((link) => backend.set({ link }));
  bridge.onQuitAsked(() => view.set({ quitting: true, create: null }));
  bridge.onUpdate((update: Update) => {
    const old = backend.get().state;
    const whole = { ...old, ...update } as State;
    const next = old ? keep(old, whole) : whole;
    if (update.settings) document.documentElement.lang = next.settings.language === 'zh' ? 'zh-CN' : 'en';
    backend.set({ state: next });
    if (!old) return;
    if (update.demo && update.demo.scene !== old.demo?.scene) return;
    if (next.headline && next.headline !== old.headline) {
      view.set({ lit: next.headline.about, heard: true });
      clearTimeout(unlit);
      unlit = window.setTimeout(() => view.set({ lit: null }), 4500);
    }
    // Show results when the last task finishes unless that would interrupt typing.
    const allDone = (s: State) => s.tasks.length > 1 && s.tasks.every((t) => t.state === 'done');
    if (allDone(next) && !allDone(old) && view.get().at.kind === 'all' && !view.get().draft && !view.get().talk) go({ kind: 'results' });
  });
}

/** Capture the old positions before switching views. */
export function go(at: At): void {
  acted();
  snap();
  view.set({ at, shot: false, to: undefined, talk: false, replyTo: null, heard: false });
}

export const keyOf = <K extends CallName>(name: K, args: Calls[K]): string => `${name}:${'computer' in args && !('text' in args) && !('task' in args) ? args.computer : 'task' in args ? args.task : ''}`;
const ONCE = new Set<CallName>(['takeOver', 'pause', 'handBack', 'resume', 'start', 'shutDown', 'cancel', 'retry', 'promote', 'remove']);

export async function call<K extends CallName>(name: K, args: Calls[K]): Promise<boolean> {
  acted();
  const before = backend.get().state?.talk.at(-1)?.id;
  // Coalesce repeated clicks and paint before calling the backend.
  const key = keyOf(name, args), once = ONCE.has(name);
  if (once && view.get().acting[key]) return false;
  if (once) view.set({ fail: null, acting: { ...view.get().acting, [key]: true } });
  const reply: Reply = await bridge.call(name, args).finally(() => { if (once) { const { [key]: _, ...rest } = view.get().acting; view.set({ acting: rest }); } });
  acted();
  // Keep the captain's explanation visible when the connection drops.
  const state = backend.get().state, last = state?.talk.at(-1);
  const explained = name === 'takeOver' && 'computer' in args && !reply.ok && reply.why === 'not-now'
    && last?.from === 'boss' && last.id !== before && state?.headline?.about && findComputer(state, args.computer)?.task === state.headline.about;
  view.set(explained ? { fail: null, heard: true } : { fail: reply.ok ? null : reply.why === 'not-now' && MISSED[name] ? MISSED[name] : reply.why === 'no-memory' ? short(name, 'computer' in args ? args.computer : null) : reply.why });
  return reply.ok;
}
const MISSED: Partial<Record<CallName, Told>> = { takeOver: 'no-take', pause: 'no-pause', handBack: 'no-back', resume: 'no-go' };
/** Exclude the computer about to start. */
function short(name: CallName, except: Computer['id'] | null): Told {
  const { state } = backend.get(), on = !!state && running(state, except).length > 0;
  return name === 'createComputers' ? on ? 'no-memory-new' : 'no-memory-new-alone' : on ? 'no-memory' : 'no-memory-alone';
}
export async function report(doing: Promise<Reply | null>): Promise<void> {
  const reply = await doing;
  view.set({ fail: reply && !reply.ok ? reply.why : null });
}


/** A stable string lets the right pane skip unrelated updates. */
export type Stage = 'first' | 'all' | 'results' | 'settings' | 'usage' | `solo:${string}` | `result:${string}`;
export function stageOf(s: State, at: At): Stage {
  if (at.kind === 'settings' || at.kind === 'usage') return at.kind;
  if (at.kind === 'results') return 'results';
  const task = at.kind === 'task' ? findTask(s, at.id) : null;
  if (task?.state === 'done' || task?.state === 'cancelled') return `result:${task.id}`;
  if (s.computers.length === 0) return 'first';
  if (at.kind === 'computer') return s.computers.some((c) => c.id === at.id) ? `solo:${at.id}` : 'all';
  if (task) {
    const c = s.computers.find((x) => x.task === task.id);
    return c ? `solo:${c.id}` : 'all';
  }
  return 'all';
}
export function openTask(s: State, at: At): string | null {
  if (at.kind === 'task') return at.id;
  if (at.kind === 'computer') return s.computers.find((c) => c.id === at.id)?.task ?? null;
  return null;
}
export const useStage = (): Stage => { const at = view.use((v) => v.at); return useB((s) => stageOf(s, at)); };

export const findComputer = (s: State, id: string | null): Computer | undefined => s.computers.find((c) => c.id === id);
export const findTask = (s: State, id: string | null): Task | undefined => s.tasks.find((t) => t.id === id) ?? s.cancelled?.find((t) => t.id === id);
/** Steps start at one. A declined step counts as complete even without a check mark. */
export const stepNo = (t: Task): number => Math.min(t.steps.length, t.steps.filter((x) => x.state === 'done' || x.state === 'sent-back' || x.state === 'todo' && x.note).length + 1);
export const running = (s: State, except: Computer['id'] | null = null): Computer[] => s.computers.filter((c) => c.id !== except && c.state !== 'off' && c.state !== 'failed');
export const memoryLeft = (s: State): number => s.memory.total - s.memory.others - s.computers.reduce((n, c) => n + (c.state === 'off' || c.state === 'failed' ? 0 : c.spec.memory), 0);
export const modelName = (s: State, role: 'boss' | 'hands'): string => {
  const id = s.models[role];
  return s.catalogs[id.split(':')[0]!]?.models.find(m => m.id === id)?.name ?? s.choices[role].find(m => m.id === id)?.name ?? textIn(s.settings.language).models.choose;
};
/** Keep in sync with src/backend/names.ts. Available memory can lower the limit. */
export const MOST_COMPUTERS = 16;
/** Use the default office configuration to estimate how many more computers will fit. */
export const OFFICE_MEMORY = 3;
export const roomLeft = (s: State): number => Math.max(0, Math.min(Math.floor(memoryLeft(s) / OFFICE_MEMORY), MOST_COMPUTERS - s.computers.length));
