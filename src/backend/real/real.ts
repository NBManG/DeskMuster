import { excerpt, noFolder, replyLanguage, stepTitle } from '../output.ts';
import * as zh from './patterns-zh.ts';
import { computerState, controlled } from '../boss/states-zh.ts';
import { startsWithStop } from './stop.ts';
import { fallbackEn } from './words-en.ts';
import { fallbackZh } from './words-zh.ts';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import type { Message, Settings, Turning, CallName, Calls, Computer, ComputerId, FileId, Flag, Provider, Question, Reply, Spec, State, Step, Task, TaskFile, Unsure, TaskId, Update, Usage } from '../../contract/index.ts';
import { MOST_FILE_BYTES, MOST_TEXT, type Fail } from '../../contract/index.ts';
import { explain, textIn } from '../../text/index.ts';
import type { Feed } from '../../updates/manifest.ts';
import { Updates } from '../../updates/updates.ts';
import type { Backend } from '../backend.ts';
import { Boss, STATE, checkPlan, correctedTitle, shutdownRequest, dangerous, needed, noProgram, remade, reported, sources, untilTold, type DispatchPort, type Gives, type Left, type Plan, type PlanAsk, type ReviewAsk, type Seen, type SteadyLook, type Verdict } from '../boss/boss.ts';
import { BossError } from '../boss/chat.ts';
import { HandsError, type Answer, type Hands, type HandsEvent, type HandsQuestion, type Job as Order, type Page } from '../hands/index.ts';
import { MachineError, type Agent, type Machine, type Machines, type Setup } from '../machines/index.ts';
import { Catalog } from '../catalog.ts';
import { FLAGS, MOST, OFFICE, countUp, highest, kindOf, mask } from '../names.ts';
import type { Relay } from '../relay/index.ts';
import type { Secrets } from '../secrets/index.ts';
import { onward } from './steps.ts';
import { OURS, about, absent, askedAt, barred, missed, plainNo, refused, refuses, toldOf, toldParts, unbarred, unsaid } from './refusal.ts';
import { Book, LIMIT, newJob, type Asking, type Attempt, type Chore, type Input, type Job, type OrderLine, type Listed, recent } from './book.ts';
import { files, folder, opens, safeName, saveCopy } from './files.ts';
import { alike, remake, remakeScreen, thumb } from './preview.ts';
import { dispatch, fits } from './queue.ts';
import { compare, keep, sights } from './sights.ts';
import { cents, today, week } from '../usage.ts';
import { ADDED, words } from './words.ts';

export interface Parts { data: string; machines: Machines; hands: Hands; relay: Relay; secrets: Secrets; feed?: Feed | null; borrow?: () => Promise<string | null>; pace?: number; supervise?: boolean }
import { storeError } from './store.ts';

const OK: Reply = { ok: true };
const no = (why: Exclude<Reply, { ok: true }>['why']): Reply => ({ ok: false, why });
const QUIET = 180_000;
const GLANCE_GAP = 20_000;
const LONG_STEP = 240_000, MANY_ACTIONS = 40;
const STEADY_LOOK = 180_000, STEADY_ACTIONS = 25, STEADY_FAILS = 3;
const BLIND = 3;
const stopRequested = (text: string) => zh.stopWords.test(text) || /^(?:please )?stop(?: now| please)?[.!]?$/i.test(text);
const mayWantToStop = (text: string) => startsWithStop(text) || (zh.stopSense.test(text) && !zh.goSense.test(text));
const TWICE = 2, NAGS = 2;
const PATIENT = 300_000;
const DEAF = 180_000, ONE_MISS = 45_000;
const BOSS_LIMIT = { calls: 12, usd: 0.3 };
const PICTURES = 8;
const AGAIN = 3500;
const SHOTS = 20;
const MOST_FILES = 20;
const FEW = 3;
const LOW_MEMORY = 2;
const TELL = 5000;

interface Recent {
  all?: number; now?: string; told?: number; fine?: boolean; stale?: boolean; last?: Uint8Array | null;
  at: number; looked: number; actions: string[]; shot: string | null;
  plan: Step[];
  step: string; since: number; count: number;
}
const quiet = (): Recent => ({ at: 0, looked: 0, actions: [], shot: null, plan: [], step: '', since: Date.now(), count: 0 });


export class RealBackend implements Backend {
  readonly media: string;
  onUpdate: (update: Update) => void = () => {};
  onClipboard: (computer: ComputerId, text: string) => void = () => {};
  readonly #data: string;
  readonly #machines: Machines;
  readonly #hands: Hands;
  readonly #relay: Relay;
  readonly #secrets: Secrets;
  readonly #borrow: () => Promise<string | null>;
  readonly #pace: number;
  readonly #supervise: boolean;
  // Wait for the last screenshot and files before another task can overwrite them.
  readonly #keeping = new Map<ComputerId, Attempt>();
  readonly #turnings = new Map<ComputerId, { to: Turning['to']; reply: Promise<Reply> }>();
  readonly #calmNow = new WeakSet<Attempt>();
  readonly #handing = new Map<string, string[]>();
  readonly #book: Book;
  readonly #catalog: Catalog;
  readonly #updates: Updates;
  readonly #agents = new Map<ComputerId, Agent>();
  readonly #watching = new Map<ComputerId, () => void>();
  readonly #counting = new Map<ComputerId, Promise<void>>();
  readonly #holding = new Map<ComputerId, PromiseWithResolvers<boolean>>();
  readonly #turns = new Map<ComputerId, Promise<unknown>>();
  readonly #answering = new Map<TaskId, Promise<unknown>>();
  readonly #resuming = new WeakMap<Attempt, Promise<boolean>>();
  readonly #deaf = new Map<ComputerId, { ms: number; at: number }>();
  readonly #poking = new Set<ComputerId>();
  readonly #idle = new WeakSet<Attempt>();
  readonly #giving = new Map<Attempt, Promise<void>>();
  readonly #stopping = new Map<ComputerId, { since: number }>();
  readonly #leaving = new Set<ComputerId>();
  readonly #wanted = new Set<ComputerId>();
  readonly #booting = new Set<ComputerId>();
  readonly #discarding = new Set<ComputerId>();
  // Reserve memory only until the new computer appears in measured usage.
  readonly #owed = new Set<ComputerId>();
  #arranging = false;
  readonly #interrupted = new WeakSet<Chore>();
  #listening: { chore: Chore & { kind: 'plan' }; steer(order: OrderLine): void; abort(): void } | undefined;
  readonly #running = new Map<string, string>();
  readonly #tries = new Map<string, { k: number; since: number }>();
  readonly #recent = new Map<TaskId, Recent>();
  readonly #glancing = new Set<TaskId>();
  readonly #filling = new Set<TaskId>();
  readonly #counted = new Map<string, { calls: number; usd: number }>();
  readonly #ended = new WeakSet<Attempt>();
  readonly #touches = new WeakMap<Job, number>();
  readonly #typed = new Set<string>();
  readonly #before = new Map<string, Pick<Provider, 'key' | 'state'>>();
  readonly #unsure = new Set<string>();
  readonly #unread = new Set<string>();
  readonly #checking = new Map<string, symbol>();
  readonly #saving = new Map<string, Promise<void>>();
  readonly #early = new Map<Computer, { path: string | null; language: Settings['language'] }>();
  readonly #sent = new Map<keyof State, string>();
  #free: number | null = null;
  // Discard late measurements when a newer result has already arrived.
  #weighs = 0;
  readonly #looking = new Map<TaskId, { over: Promise<void>; more: boolean }>();
  readonly #catching = new Map<TaskId, Promise<unknown>>();
  #weighed = 0;
  readonly #ending = new Set<Promise<unknown>>();
  #ready = false;
  #toldBroken = false;
  #closing = false;
  #timer: NodeJS.Timeout | null = null;
  #ticks = 0;

  constructor({ data, machines, hands, relay, secrets, feed = null, borrow = () => Promise.resolve(null), pace = 1, supervise = false }: Parts) {
    this.#supervise = supervise;
    this.#data = data; this.#machines = machines; this.#hands = hands; this.#relay = relay; this.#secrets = secrets; this.#pace = pace; this.#borrow = borrow;
    this.media = folder(data, 'media');
    this.#book = new Book(data);
    if (this.#book.fresh) this.#misc.firstModel = true;
    this.#catalog = new Catalog(this.state, this.#book.catalog, relay, () => this.#commit());
    this.#updates = new Updates(feed, data, status => { this.state.updateStatus = status; this.#commit(); });
    this.state.trouble = this.#retired();
    if (this.#book.broken) this.#say(this.#text.recovery.records(this.#book.broken));
    for (const job of this.#book.jobs.values()) {
      this.#markOmission(job);
      const { run } = job;
      if (!run?.pendingLook) continue;
      const last = relay.used(`boss/watch-${job.task.id}~${run.looks}`);
      const paid = last.calls ? last : run.pendingLook;
      run.watched += paid.usd;
      run.asked = (run.asked ?? 0) + paid.calls;
      delete run.pendingLook;
      this.#showSpent(job);
    }
    for (const c of this.state.computers) c.pixels ??= { width: this.#misc.display.width, height: this.#misc.display.height };
    for (const c of this.state.computers) { delete c.turning; if (c.clock) c.clock = { spent: c.clock.spent, since: null }; }
    for (const [k, v] of Object.entries(this.state)) this.#sent.set(k as keyof State, JSON.stringify(v));
  }

  get state(): State { return this.#book.state; }
  #fallback(job: Job) { return this.#language(job) === 'en' ? fallbackEn : fallbackZh; }
  get #words() { return words(this.state.settings.language); }
  #language(job: Job) { return job.task.language ?? replyLanguage(job.original ?? job.text, this.state.settings.language); }
  #requestLanguage({ text, about, files }: OrderLine) {
    const job = about ? this.#job(about) ?? this.#book.gone.get(about) : null;
    const { settings, computers, tasks } = this.state;
    const names = [
      ...computers.map(c => c.name),
      ...tasks.flatMap(t => [t.title, ...t.files.map(f => f.name), ...(this.#job(t.id)?.makes ?? [])]),
      ...files.map(f => f.name),
      ...this.#misc.given.map(f => f.name),
    ];
    return replyLanguage(text, job ? this.#language(job) : settings.language, settings.language, names);
  }
  #voice(job: Job) { return words(this.#language(job)); }
  get #text() { return textIn(this.state.settings.language); }
  get #misc() { return this.#book.misc; }

  run(): void { void this.#open(); }

  async #open(): Promise<void> {
    const { state } = this;
    this.#relay.onTrouble = (t) => { void this.#trouble(t); };
    this.#machines.onChange = (m) => this.#changed(m);
    this.#machines.onClipboard = (id, text) => this.onClipboard(id, text);
    if (this.#misc.closed && !this.#book.broken) state.headline = null;
    this.#misc.closed = false;
    void this.#updates.set(state.settings.autoUpdate);
    this.#commit();
    for (const p of state.providers) {
      const read = p.state === 'none' ? null : await this.#readKey(p);
      if (read === undefined && !this.#typed.has(p.id)) { p.state = 'bad'; this.#unread.add(p.id); this.#say(this.#words.keyUnreadable); continue; }
      let key = read ?? null;
      if (!key && p.id === 'openrouter') key = await this.#borrow().catch(() => null);
      if (this.#typed.has(p.id)) { if (key && this.#before.has(p.id)) this.#relay.setKey(p.id, key); continue; }
      if (!key) { p.key = null; p.state = 'none'; continue; }
      p.key = mask(key);
      this.#relay.setKey(p.id, key);
      if (p.state !== 'ok') { p.state = 'checking'; void this.#check(p.id, null); }
    }
    if (this.#closing) return;
    const port = await this.#keep('relay', () => this.#relay.listen(this.#misc.relay));
    if (this.#closing) { this.#relay.close(true); return; }
    this.#misc.relay = port;
    void this.#credit();
    this.#commit();
    const now = await this.#keep('machines', () => this.#machines.connect({ relay: port }));
    if (this.#closing) return;
    for (const id of [...this.#misc.removing]) void this.#erase(id);
    // The keeper may still know about computers missing from a recovered database.
    if (this.#book.fresh) for (const m of now) {
      if (this.#computer(m.id)) continue;
      this.#misc.ids = Math.max(this.#misc.ids, Date.now());
      const n = m.id.replace(/^pc-/, '');
      const name = textIn(state.settings.language).recovery.computer(n);
      const c: Computer = {
        id: m.id, name, flag: m.flag ?? 'teal', own: !!m.own, spec: m.spec ?? OFFICE,
        state: m.state, why: m.why, control: 'ai', download: null, task: null, clock: null, screen: null,
      };
      state.computers.push(c);
      if (m.own && !m.imported) { c.state = 'starting'; this.#setup(c); continue; }
      this.#misc.made.push(m.id);
      (this.#misc.recovered ??= []).push(m.id);
    }
    // Subscribe synchronously after the snapshot so startup events cannot fall through the gap.
    this.#ready = true;
    const had = new Set(state.computers.filter((c) => c.task).map((c) => c.id));
    for (const c of [...state.computers]) {
      const m = now.find((x) => x.id === c.id);
      const setupTask = this.#job(c.task)?.task;
      if (setupTask?.kind === 'setup') {
        if (this.#booting.has(c.id)) continue;
        // A stale installation record can outlive a successful handoff. Never delete user files on that evidence alone.
        if (!m?.imported) { void this.#discard(c, 'interrupted'); continue; }
        this.#endSetup(setupTask);
        if (!this.#misc.made.includes(c.id)) this.#misc.made.push(c.id);
      }
      if (m?.state === 'on' && m.agent) { this.#cameOn(c, m, true); continue; }
      if (this.#booting.has(c.id)) continue;
      const wanted = c.state === 'on' || c.state === 'starting' || c.state === 'downloading';
      this.#lose(c, 'restarted');
      if (!wanted) continue;
      Object.assign(c, { state: 'starting', download: null, screen: m?.state === 'starting' && m.pid !== null ? { kind: 'live', pid: m.pid } : null, control: 'ai', why: null });
      if (m?.state !== 'starting' || m.download) { this.#booting.add(c.id); this.#early.set(c, { path: null, language: this.state.settings.language }); }
    }
    await this.#weigh();
    if (!this.#closing && this.#free === null) await this.#weigh();
    if (this.#closing) return;
    const left: string[] = [];
    for (const [c, { path, language }] of [...this.#early].sort(([a], [b]) => Number(had.has(b.id)) - Number(had.has(a.id)))) {
      this.#early.delete(c);
      this.#booting.delete(c.id);
      if (!this.#computer(c.id) || this.#discarding.has(c.id)) continue;
      if (this.#fits(c.spec.memory)) { void this.#boot(c, path, language); continue; }
      if (path) { void this.#discard(c, this.#short()); continue; }
      c.state = 'off';
      left.push(c.name);
    }
    if (left.length) this.#say(this.#free === null ? this.#words.noMeasureAgain(left) : this.#words.noRoomAgain(left));
    await this.#weigh();
    if (this.#closing) return;
    for (const id of this.#relay.kept()) if (!state.computers.some((c) => c.state === 'on' && c.task === id)) this.#relay.revoke(id);
    this.#timer = setInterval(() => this.#tick(), 1000 / this.#pace);
    this.#commit();
    this.#go();
  }

  // Null means no saved credential. Undefined means it could not be read or no longer matches.
  async #readKey(p: Provider): Promise<string | null | undefined> {
    for (let k = 0; ; k++) {
      try { const key = await this.#secrets.get(p.id); return key && p.key && mask(key) !== p.key ? undefined : key; } catch (e) { this.#log('secrets', e); }
      if (k >= 2 || this.#closing) return undefined;
      await this.#rest(1000 * (k + 1));
    }
  }

  async #keep<T>(what: string, doing: () => Promise<T>): Promise<T> {
    for (let k = 0; ; k++) {
      try { return await doing(); } catch (e) { this.#log(what, e); await this.#rest(Math.min(1000 * 2 ** k, 15_000)); if (this.#closing) return new Promise(() => {}); }
    }
  }

  async close(how: 'quit' | 'signal'): Promise<void> {
    if (this.#closing) return;
    this.#closing = true;
    this.#updates.stop();
    this.#listening?.abort();
    if (this.#timer) clearInterval(this.#timer);
    for (const stop of this.#watching.values()) stop();
    this.#misc.closed = how === 'quit';
    for (const c of this.state.computers) if (c.task) this.#clock(c);
    this.#save();
    this.#relay.close(how === 'signal');
    if (how === 'quit') await this.#machines.close().catch((e: unknown) => this.#log('close', e));
    else this.#machines.detach();
    this.#book.close();
  }

  #tick(): void {
    this.#ticks += 1;
    for (const [id, { since }] of this.#stopping) {
      const c = this.#computer(id);
      if (c && c.control !== 'you' && Date.now() - since >= DEAF / this.#pace) {
        this.#say(this.#words.restarted(c.name));
        void this.#restart(c);
      }
    }
    if (this.#ticks % 10 === 0) void this.#weigh().then(() => this.#commit());
    if (this.#ticks % 15 === 0) for (const c of this.state.computers) void this.#poke(c);
    if (this.#ticks % 15 === 0 && (this.state.trouble?.kind === 'offline' || this.#unread.size)) void this.#recheck();
    for (const t of this.state.tasks) {
      const r = this.#recent.get(t.id);
      if (t.steady) { this.#keepUp(t); continue; }
      if (t.state === 'working' && r && Date.now() - r.at > QUIET / this.#pace) { r.at = Date.now(); this.#glance(t.id, 'No activity for three minutes'); }
      this.#long(t);
    }
  }

  async call<K extends CallName>(name: K, args: Calls[K]): Promise<Reply> {
    if (!Object.hasOwn(this.#does, name) || this.#closing) return no('unknown');
    const reply = await (this.#does[name] as (a: Calls[K]) => Reply | Promise<Reply>)(args);
    this.#commit();
    this.#go();
    return reply;
  }

  readonly #does: { [K in CallName]: (args: Calls[K]) => Reply | Promise<Reply> } = {
    tell: async ({ text: raw, to, task, files }) => {
      const text = raw.trim();
      if (!text) return no('not-now');
      if (text.length > MOST_TEXT) return no('too-long');
      const about = to && to !== this.#job(task)?.task.computer ? null : task;
      const job = this.#job(about);
      if (job?.task.kind === 'setup' && job.task.question) return this.#select(job.task, text);
      const kept: Given[] = [], used = new Set<string>();
      for (const f of files) {
        const name = availableName(f.name, used);
        const why = await this.#take(f.id, f.name, name);
        if (why) { this.#say(explain(this.#text, why)); return no(why); }
        kept.push({ id: f.id, name });
        used.add(name.toLowerCase());
      }
      const shown = files.map((f, i) => ({ ...f, name: kept[i]!.name }));
      this.#talk('user', text, { to, ...(shown.length ? { files: shown } : {}) });
      this.#hear('user', text);
      const c = this.#computer(to ?? job?.task.computer ?? null);
      const asked = job?.task.state === 'asking' && job.task.question?.kind === 'ask';
      if (!kept.length && stopRequested(text)) {
        const mine = this.#meant(about, to);
        if (this.#listening) {
          this.#stopPlanning(mine?.task.id);
          if (!mine) return OK;
        }
        if (mine) { this.#hear('boss', this.#words.heard.stopped(mine.task.title)); this.#cancel(mine); return OK; }
      }
      if (c?.control === 'you' && c.task && !(asked && c.task !== about)) { this.#hear('boss', this.#words.heard.passedOn(this.#job(c.task)?.task.title ?? '')); return kept.length ? this.#inTurn(c.id, () => this.#note(c, text, kept)) : this.#note(c, text, kept); }
      if (asked) { this.#hear('boss', this.#words.heard.passedOn(job.task.title)); return this.#answered(job, text, kept); }
      const line = { text, files: kept, to, about };
      if (this.#listening) this.#listening.steer({ ...line, before: this.#misc.heard.slice(0, -1).slice(-12) });
      else this.#book.chores.push({ id: this.#book.id('c'), kind: 'plan', ...line });
      if (!this.#keyed()) this.#noKey();
      return OK;
    },
    answer: ({ task, text }) => {
      const job = this.#job(task);
      if (!job) return no('not-found');
      if (job.task.state !== 'asking' || job.task.question?.kind !== 'ask') return no('not-now');
      if (job.task.kind === 'setup') return this.#select(job.task, text);
      this.#talk('user', text);
      this.#hear('user', `${job.task.title}：${text}`);
      this.#hear('boss', this.#words.heard.passedOn(job.task.title));
      return this.#answered(job, text);
    },
    assign: ({ task, computer }) => {
      const job = this.#job(task), c = this.#computer(computer);
      if (!job) return no('not-found');
      if (computer && !c) return no('no-computer');
      if (job.task.state !== 'queued') return no('not-now');
      job.pin = job.task.computer = computer;
      this.#say(this.#words.assigned(job.task.title, c && { computer: c.name, state: c.state === 'on' || c.state === 'failed' ? c.state : 'off', behind: this.#job(c.task)?.task.title ?? null, held: c.control === 'you' }, job.task.waitsFor?.name ?? null, !!this.state.trouble), task);
      this.#wake();
      return OK;
    },
    promote: ({ task }) => {
      const job = this.#job(task);
      if (!job) return no('not-found');
      if (job.task.state !== 'queued') return no('not-now');
      this.#toFront(job.task);
      this.#say(this.#words.promoted(job.task.title, job.task.waitsFor?.name ?? null), task);
      return OK;
    },
    cancel: async ({ task }) => {
      const job = this.#job(task);
      if (!job) return no(this.#book.gone.has(task) ? 'not-now' : 'not-found');
      if (job.task.state === 'done') return no('not-now');
      this.#stopPlanning(task);
      await this.#cancel(job);
      return OK;
    },
    retry: ({ task }) => {
      const job = this.#job(task), gone = this.#book.gone.get(task);
      if (gone) { this.#revive(gone); this.#wake(); return OK; }
      if (!job) return no('not-found');
      return this.#more(job);
    },
    takeOver: ({ computer }) => this.#turn(computer, 'you', () => this.#hold(computer, 'you')),
    pause: ({ computer }) => this.#turn(computer, 'paused', () => this.#hold(computer, 'paused')),
    handBack: ({ computer }) => this.#turn(computer, 'ai', () => this.#release(computer)),
    resume: ({ computer }) => this.#turn(computer, 'go', () => this.#release(computer)),
    createComputers: async ({ name, flag, count, spec, image }) => {
      if (!name.trim() || !Number.isInteger(count) || count < 1) return no('not-now');
      const path = image && this.#misc.picked?.find(f => f.id === image.file.id)?.path;
      if (image && (!path || basename(path) !== image.file.name)) return no('bad-image');
      if (this.state.computers.length + count <= MOST) await this.#fresh(count * spec.memory);
      const why = this.#room(count, spec);
      if (why) return no(why);
      if (image) this.#misc.picked = this.#misc.picked?.filter(f => f.id !== image.file.id) ?? [];
      this.#create(name.trim(), flag, count, spec, path ?? null);
      return OK;
    },
    start: async ({ computer }) => {
      const c = this.#computer(computer);
      if (!c) return no('no-computer');
      if (c.state !== 'off' && c.state !== 'failed') return no('not-now');
      return this.#mark(c, 'on', async () => {
        if (!this.#leaving.has(c.id)) await this.#fresh(c.spec.memory);
        return this.#computer(computer)?.state === 'starting' ? OK : this.#start(computer);
      });
    },
    shutDown: ({ computer }) => {
      const c = this.#computer(computer);
      if (!c) return no('no-computer');
      if (c.task || c.state !== 'on') return no('not-now');
      this.#off(c);
      this.#leaving.add(c.id);
      void this.#ends(this.#machines.shutDown(c.id)).catch((e: unknown) => this.#log('shutDown', e)).then(async () => {
        this.#leaving.delete(c.id);
        if (this.#closing) return;
        await this.#weigh();
        if (this.#wanted.delete(c.id) && !this.#closing) this.#rouse();
        this.#go();
      });
      return OK;
    },
    remove: ({ computer }) => {
      const c = this.#computer(computer);
      if (!c) return no('no-computer');
      if (c.task || c.state === 'starting') return no('not-now');
      this.#say(this.#words.removed(c.name));
      this.#remove(c);
      return OK;
    },
    setKey: ({ provider, key }) => {
      const p = this.state.providers.find((x) => x.id === provider);
      if (!p) return no('no-provider');
      const plain = key.replace(/[\s\uFEFF\u200B]/g, '');
      if (!/^[\x21-\x7e]{8,512}$/.test(plain)) { if (p.key && (p.state === 'ok' || p.state === 'checking')) { this.#say(this.#words.keyNotTaken); return OK; } p.key = '…'; p.state = 'bad'; return OK; }
      this.#typed.add(provider);
      this.#unread.delete(provider);
      if (p.key && (p.state === 'ok' || p.state === 'checking') && !this.#before.has(provider)) this.#before.set(provider, { key: p.key, state: p.state });
      p.key = mask(plain);
      p.state = 'checking';
      void this.#check(provider, plain);
      return OK;
    },
    refreshModels: ({ provider }) => this.#catalog.refresh(provider),
    addModel: args => this.#catalog.edit(args),
    removeModel: args => this.#catalog.edit(args),
    setModel: async args => {
      const reply = await this.#catalog.choose(args);
      if (reply.ok && (this.state.trouble?.kind === 'model' || this.state.trouble?.kind === 'key' && this.#keyed())) await this.#trouble(null);
      return reply;
    },
    setSettings: (some) => {
      const { language, theme, autoUpdate } = { ...this.state.settings, ...some };
      if (language !== 'zh' && language !== 'en') return no('not-now');
      const before = this.#text;
      this.state.settings = { language, theme, autoUpdate };
      // Existing messages and answer buttons keep their original language.
      if (before !== this.#text) for (const task of this.state.tasks) {
        if (task.kind !== 'setup' || !task.computer) continue;
        const { setup, computers } = this.#text;
        const labels = new Map([
          ...Object.keys(setup.steps).map(k => [before.setup.steps[k as Setup['stage']], setup.steps[k as Setup['stage']]] as const),
          [before.setup.installing, setup.installing], [before.setup.unpack, setup.unpack], [before.computers.downloading, computers.downloading],
        ]);
        for (const step of task.steps) step.text = labels.get(step.text) ?? step.text;
        task.line = labels.get(task.line) ?? task.line;
        const name = this.#computer(task.computer)?.name;
        if (name) task.title = setup.title(name);
      }
      if (some.autoUpdate !== undefined) {
        this.#misc.choseUpdates = true;
        void this.#updates.set(autoUpdate, true);
      }
      return OK;
    },
    measure: async () => { await this.#fresh(); return OK; },
    checkAgain: async () => { await this.#recheck(); return OK; },
    demo: () => no('unknown'),
  };

  #allowed(job: Job): number | undefined {
    const at = job.attempt;
    if (at?.allow === undefined) return job.allow;
    return Math.max(0, at.allow - (job.sends ?? []).filter((x) => x.trip === at.id).length);
  }
  #more(job: Job): Reply {
    const kind = job.task.question?.kind;
    if (job.task.state !== 'asking' || !kind || kind === 'ask') return no('not-now');
    const lost = job.asking?.kind === 'lost' ? this.#at(job) : null;
    if (lost?.control === 'you') return no('not-now');
    const limit = job.asking?.kind === 'limit', at = this.#at(job), goesOn = limit && at?.state === 'on';
    if (limit) { const more = job.run?.step ?? LIMIT; job.limit = { calls: this.#calls(job) + more.calls, usd: this.#spent(job) + more.usd }; if (job.task.steady) job.task.steady.stopAt = Math.round(job.limit.usd * 100) / 100; }
    // Resume the interrupted inspection or correction without submitting the whole task again.
    const last = this.#allowed(job), rest = kind === 'again' && last !== 0 ? undefined : last;
    if (kind === 'again') job.submitted = null;
    if (!goesOn) job.noes = job.brushed = undefined;
    if (job.run) job.run.fails = 0;
    this.#say(goesOn || job.run ? this.#words.more(job.task.title) : (deed(job) ? this.#words.retryDeed : this.#words.retry)(job.task.title), job.task.id);
    job.retold = goesOn || job.run ? undefined : this.state.talk.at(-1)?.id;
    this.#over(job);
    if (lost) {
      this.#leave(job);
      this.#requeue(job, null);
      job.allow = rest;
      if (lost.state === 'on') void this.#restart(lost);
      return OK;
    }
    const c = this.#at(job);
    if (c?.control === 'paused') c.control = 'ai';
    if (c?.state === 'on') this.#again(job, c, goesOn, rest);
    else { this.#requeue(job, null); job.allow = rest; }
    return OK;
  }

  grant(id: FileId, path: string): void {
    this.#misc.picked = [...(this.#misc.picked ?? []).filter(f => f.id !== id), { id, path }];
    this.#save();
  }

  async save(files: FileId[], to: string): Promise<Reply> {
    for (const id of files) {
      const at = this.#find(id);
      if (!at) return no('no-file');
      try { saveCopy(at.path, to, at.name); } catch (e) { this.#log('save', e); return no('no-room'); }
    }
    return OK;
  }
  open(file: FileId): Promise<Reply> {
    const at = this.#find(file);
    if (!at) return Promise.resolve(no('no-file'));
    if (!opens(at.name)) return Promise.resolve(no('cannot-open'));
    try {
      const to = folder(this.#data, 'open', String(Date.now()));
      return Promise.resolve({ ok: true, path: join(to, saveCopy(at.path, to, at.name)) });
    } catch (e) { this.#log('open', e); return Promise.resolve(no('no-room')); }
  }
  async joinScreen(id: ComputerId, ticket: string): Promise<Reply> { return this.#screen(id, () => this.#machines.joinScreen(id, ticket)); }
  display({ width }: { width: number; height: number }): void { this.#misc.display = width >= 2560 ? { width: 2560, height: 1440, scale: 1.5 } : { width: 1920, height: 1080, scale: 1 }; this.#commit(); void this.#tellBroken(); }
  async #tellBroken(): Promise<void> {
    if (!this.#book.broken || this.#toldBroken) return;
    this.#toldBroken = true;
    for (const wait of [1500, 6000]) {
      await this.#rest(wait);
      const { headline } = this.state;
      if (this.#closing || headline?.text !== this.#text.recovery.records(this.#book.broken)) return;
      this.state.headline = null; this.#commit();
      await this.#rest(200);
      if (this.#closing || this.state.headline) return;
      this.state.headline = headline; this.#commit();
    }
  }
  async typeText(id: ComputerId, text: string): Promise<Reply> { if (this.#computer(id)?.control !== 'you') return no('not-now'); return this.#screen(id, () => this.#machines.typeText(id, text)); }
  async setClipboard(id: ComputerId, text: string): Promise<Reply> { if (this.#computer(id)?.control !== 'you') return no('not-now'); return this.#screen(id, () => this.#machines.setClipboard(id, text)); }
  async #screen(id: ComputerId, does: () => Promise<void | boolean>): Promise<Reply> {
    if (!this.#computer(id)) return no('no-computer');
    try { return await does() === true ? { ok: true, set: true } : OK; } catch (e) { this.#log('screen', e); return no('not-now'); }
  }

  async #take(id: FileId, name: string, as: string): Promise<Fail | null> {
    const taken = this.#misc.given.find(g => g.id === id);
    if (taken) return taken.name === as ? null : 'unreadable';
    const from = this.#misc.picked?.find(f => f.id === id)?.path;
    if (!from || basename(from) !== name || !/^[\w-]{1,64}$/.test(id)) return 'unreadable';
    if (!safeName(name) || !safeName(as)) return 'bad-name';
    try {
      const s = statSync(from);
      if (!s.isFile()) return s.isDirectory() ? 'folder' : 'unreadable';
      if (s.size > MOST_FILE_BYTES) return { tooBig: [name] };
      await copyFile(from, join(folder(this.#data, 'given', id), as));
    } catch (e) { this.#log('take', e); return (e as NodeJS.ErrnoException).code === 'ENOSPC' ? 'no-room' : 'unreadable'; }
    this.#misc.picked = (this.#misc.picked ?? []).filter(f => f.id !== id);
    this.#misc.given.push({ id, name: as });
    return null;
  }
  #out(task: TaskId, name: string): string { return join(this.#data, 'tasks', task, name); }
  #given(id: FileId, name: string): string { return join(this.#data, 'given', id, name); }
  #find(id: FileId): { path: string; name: string } | null {
    const g = this.#misc.given.find((x) => x.id === id);
    if (g) return { path: this.#given(g.id, g.name), name: g.name };
    for (const t of [...this.state.tasks, ...this.state.cancelled ?? []]) if (t.state === 'done' || t.state === 'cancelled') for (const f of t.files) if (f.id === id) return { path: this.#out(t.id, f.name), name: f.name };
    return null;
  }

  #promised(): number { return this.state.computers.reduce((n, c) => n + (this.#owed.has(c.id) ? c.spec.memory : 0), 0); }
  #fits(memory: number): boolean { return this.#free !== null && fits(memory, this.#free, this.#promised()); }
  #short(): 'no-memory' | 'no-measure' { return this.#free === null ? 'no-measure' : 'no-memory'; }
  #room(count: number, spec: Spec): 'too-many' | 'no-memory' | 'no-measure' | null {
    return this.state.computers.length + count > MOST ? 'too-many' : this.#fits(count * spec.memory) ? null : this.#short();
  }
  #start(computer: ComputerId): Reply {
    const c = this.#computer(computer);
    if (!c) return no('not-found');
    if (c.state !== 'off' && c.state !== 'failed') return no('not-now');
    if (!this.#leaving.has(c.id) && !this.#fits(c.spec.memory)) return no(this.#short());
    void this.#boot(c);
    return OK;
  }
  #ends<T>(work: Promise<T>): Promise<T> {
    const end = work.catch(() => {}).finally(() => this.#ending.delete(end));
    this.#ending.add(end);
    return work;
  }
  #create(name: string, flag: Flag | null, count: number, spec: Spec, path: string | null = null): Computer[] {
    let n = 0;
    return Array.from({ length: count }, (_, k) => {
      const { computers } = this.state;
      while (computers.some((c) => c.name === countUp(name, n))) n += 1;
      const free = FLAGS.filter((f) => !computers.some((c) => c.flag === f));
      const c: Computer = {
        id: this.#book.id('pc'), name: countUp(name, n), flag: (k === 0 && flag) || (free[0] ?? 'teal'), own: !!path, spec,
        state: 'starting', download: null, why: null, control: 'ai', task: null, clock: null, screen: null,
      };
      this.state.computers = [...computers, c];
      if (path) this.#setup(c);
      void this.#boot(c, path);
      return c;
    });
  }
  #setup(c: Computer): void {
    const title = this.#text.setup.title(c.name);
    const job = newJob(this.#book.id('t'), { title, short: title, brief: '', text: '', rules: [], makes: [], inputs: [], files: [], after: [], pin: c.id });
    const t = job.task;
    c.task = t.id;
    t.kind = 'setup';
    t.steps = Object.values(this.#text.setup.steps).map((text) => ({ text, state: 'todo', note: null }));
    this.#book.jobs.set(t.id, job);
    this.state.tasks.push(t);
    this.#progress(t, { stage: 'read' });
  }
  #progress(t: Task, { stage, os, users, short, host, download, unpack, addDesktop, unsafe, removed }: Setup): void {
    if (removed) { this.#say(this.#text.setup.removed(removed)); return; }
    const now = Object.keys(this.#text.setup.steps).indexOf(stage);
    t.state = users ? 'asking' : 'working';
    const amount = download && this.#text.setup.bytes(download);
    t.line = unpack ? this.#text.setup.unpack : amount ? this.#text.setup.downloading(amount) : this.#text.setup.steps[stage];
    if (os) t.brief = os;
    t.question = users ? { kind: 'ask', text: this.#text.setup.which(this.#computer(t.computer)!.name), options: users } : null;
    t.steps.forEach((s, i) => {
      s.state = i < now ? 'done' : i > now ? 'todo' : users ? 'asking' : 'doing';
      if (i < now && s.text === this.#text.setup.unpack) s.text = this.#text.setup.installing;
      if (i === now) {
        if (amount || unpack) s.text = unpack ? this.#text.setup.unpack : this.#text.setup.installing;
        s.note = unsafe ? this.#text.setup.unsafe(unsafe) : addDesktop ? this.#text.setup.addDesktop : short ? this.#text.setup.space(!!host, short) : amount ?? t.question?.text ?? os ?? null;
      }
    });
  }
  async #select(t: Task, user: string): Promise<Reply> {
    if (!t.question?.options.includes(user)) return no('not-now');
    if (!t.computer) { this.#endSetup(t); return OK; }
    try { await this.#machines.chooseUser(t.computer, user); return OK; } catch { return no('not-now'); }
  }
  #endSetup(t: Task): void {
    this.state.tasks = this.state.tasks.filter((x) => x !== t);
    this.#book.jobs.delete(t.id);
    const c = this.#computer(t.computer);
    if (c) c.task = null;
  }
  async #discard(c: Computer, code: string): Promise<void> {
    if (this.#discarding.has(c.id)) return;
    this.#discarding.add(c.id);
    const t = this.#job(c.task)!.task;
    // Startup can race cancellation. Keep the installation record until the keeper confirms cleanup.
    const result = await this.#machines.remove(c.id, true).catch((e: unknown) => { this.#log('discard', e); return 'unknown' as const; });
    this.#discarding.delete(c.id);
    if (this.#closing || this.#job(c.task)?.task !== t) return;
    if (result === 'unknown') { this.#say(this.#text.setup.cleanup(c.name)); this.#commit(); return; }
    if (result !== 'removed') {
      if (!this.#misc.made.includes(c.id)) this.#misc.made.push(c.id);
      this.#endSetup(t);
      this.#say(this.#text.setup.ready(c.name));
      if (result.state === 'on' && result.agent) this.#cameOn(c, result);
      else this.#off(c);
      this.#commit();
      this.#go();
      return;
    }
    const step = t.steps.find((s) => s.state === 'doing' || s.state === 'asking')!;
    const { copy, secure } = this.#text.setup.steps;
    const detailed = (code === 'secure' && [copy, secure].includes(step.text)) || (code === 'no-disk' && step.text === copy);
    const why = detailed && step.note ? step.note : this.#text.setup.failed(c.name, step.text, code, t.brief);
    this.#say(why);
    if (code === 'cancelled' || code === 'interrupted') this.#endSetup(t);
    else {
      t.computer = c.task = null;
      t.state = step.state = 'asking';
      step.note = why;
      t.question = { kind: 'ask', text: why, options: [this.#text.setup.dismiss] };
    }
    this.#drop(c);
    this.#erased(c.id);
    this.#go();
  }
  #drop(c: Computer): void {
    this.#off(c);
    this.state.computers = this.state.computers.filter((x) => x !== c);
  }
  #remove(c: Computer): void {
    this.#drop(c);
    for (const job of this.#book.jobs.values()) if (job.pin === c.id) { job.pin = null; if (job.task.state === 'queued') job.task.computer = null; }
    this.#misc.removing.push(c.id);
    this.#save();
    void this.#erase(c.id);
  }
  async #boot(c: Computer, path: string | null = null, language = this.state.settings.language): Promise<void> {
    Object.assign(c, { state: 'starting', download: null, why: null, screen: null });
    this.#booting.add(c.id);
    if (!this.#ready) { this.#early.set(c, { path, language }); return; }
    this.#owed.add(c.id);
    if (this.#arranging) { await Promise.resolve(); if (this.#closing) return; }
    else this.#commit();
    try {
      if (!this.#misc.made.includes(c.id)) {
        const { display } = this.#misc;
        c.pixels = { width: display.width, height: display.height };
        if (c.own && !path) throw new MachineError('image');
        await this.#machines.create({ id: c.id, language, spec: c.spec, display, image: path, flag: c.flag });
        if (this.#closing || this.#discarding.has(c.id) || !this.#computer(c.id)) {
          this.#booting.delete(c.id);
          this.#owed.delete(c.id);
          return;
        }
        Object.assign(c, { state: 'starting', download: null });
        this.#misc.made.push(c.id);
        this.#commit();
      }
      await this.#machines.start(c.id);
    } catch (e) {
      this.#log('boot', e);
      if (path) { if (!this.#closing && this.#computer(c.id) && this.#job(c.task)?.task.kind === 'setup') await this.#discard(c, e instanceof MachineError ? e.issue ?? e.why : 'interrupted'); }
      else if (!this.#closing && (c.state === 'starting' || c.state === 'downloading')) { this.#lose(c, 'moved'); Object.assign(c, { state: 'failed', screen: null, download: null, why: e instanceof MachineError ? e.why : 'unknown' }); }
    }
    this.#booting.delete(c.id);
    if (this.#closing) return;
    await this.#weigh(c.id);
    this.#commit();
    this.#go();
  }
  async #restart(c: Computer): Promise<void> {
    this.#off(c);
    c.state = 'starting';
    this.#leaving.add(c.id);
    this.#commit();
    await this.#machines.shutDown(c.id).catch((e: unknown) => this.#log('shutDown', e));
    this.#leaving.delete(c.id);
    if (!this.#closing) await this.#boot(c);
  }
  async #erase(id: ComputerId): Promise<void> {
    try { await this.#ends(this.#machines.remove(id)); } catch (e) { this.#log('remove', e); return; }
    if (!this.#closing) this.#erased(id);
  }
  #erased(id: ComputerId): void {
    void this.#weigh().then(() => this.#commit());
    this.#misc.removing = this.#misc.removing.filter((x) => x !== id);
    this.#misc.made = this.#misc.made.filter((x) => x !== id);
    delete this.#misc.seen[id]; delete this.#misc.notes[id];
    this.#commit();
  }
  #off(c: Computer): void {
    this.#watching.get(c.id)?.();
    this.#watching.delete(c.id);
    this.#agents.delete(c.id);
    this.#stopping.delete(c.id);
    this.#keeping.delete(c.id);
    if (c.state !== 'failed') Object.assign(c, { state: 'off' });
    Object.assign(c, { screen: null, control: 'ai', task: null, clock: null });
  }

  #changed(m: Machine): void {
    const c = this.#computer(m.id);
    if (!c || this.#closing || !this.#ready) return;
    const t = this.#job(c.task)?.task;
    if (m.download) {
      if (!this.#booting.has(c.id)) return;
      if (c.own) {
        const first = t?.steps[0];
        if (t?.kind !== 'setup' || first?.state !== 'doing') return;
        const text = this.#text.computers;
        first.text = t.line = text.downloading;
        first.note = m.download.total ? text.downloaded(m.download.done, m.download.total) : null;
      }
      c.state = 'downloading';
      c.download = m.download;
      this.#commit();
      return;
    }
    if (t?.kind === 'setup') {
      if (m.setup) {
        Object.assign(c, { state: 'starting', download: null });
        this.#progress(t, m.setup);
      }
      if (m.setup?.stage === 'check') this.#owed.add(c.id);
      else if ((m.setup?.stage === 'system' || !m.setup && m.state === 'starting') && this.#owed.has(c.id)) void this.#weigh(c.id);
      if (m.state !== 'on' || !m.agent || !m.imported) { this.#commit(); return; }
      this.#endSetup(t);
      this.#say(this.#text.setup.ready(c.name));
    }
    if (m.state === 'on' && m.agent) {
      if (c.state === 'on' && this.#agents.get(c.id)?.token !== m.agent.token) this.#lose(c, 'moved');
      if (c.state !== 'on' || !this.#agents.has(c.id)) this.#cameOn(c, m);
      else this.#agents.set(c.id, m.agent);
    } else if (m.state === 'starting') { if (c.state === 'off') c.state = 'starting'; if (m.pid !== null && (c.screen?.kind !== 'live' || c.screen.pid !== m.pid)) c.screen = { kind: 'live', pid: m.pid }; void this.#weigh(c.id); }
    else if (!this.#leaving.has(c.id) && c.state !== 'off' && !(m.state === 'off' && this.#booting.has(c.id))) {
      if (m.state === 'failed' && c.state === 'on' && !this.#job(c.task)) this.#say(this.#words.stopped(c.name));
      this.#lose(c, 'moved');
      this.#off(c);
      Object.assign(c, m.state === 'failed' ? { state: 'failed', why: m.why ?? 'unknown' } : { state: 'off' });
    }
    this.#commit();
    this.#go();
  }
  #lose(c: Computer, why: 'restarted' | 'moved'): void {
    const job = this.#job(c.task);
    this.#watching.get(c.id)?.();
    this.#watching.delete(c.id);
    this.#agents.delete(c.id);
    this.#stopping.delete(c.id);
    this.#keeping.delete(c.id);
    if (job) this.#bank(job, c);
    Object.assign(c, { task: null, clock: null });
    if (!job) return;
    if (job.run?.ending) { this.#halted(job); return; }
    if (why === 'moved') { if (job.pin === c.id) job.pin = null; this.#say((job.run ? this.#words.steadyMoved : deed(job) ? this.#words.movedDeed : this.#words.moved)(c.name, this.#waiting(job) || job.submitted ? null : job.task.title), job.task.id); }
    this.#requeue(job, why, why === 'moved' ? c.name : null);
  }
  #cameOn(c: Computer, { agent, pid }: Machine, rejoined = false): void {
    if (!agent) return;
    this.#agents.set(c.id, agent);
    Object.assign(c, { state: 'on', why: null, screen: pid === null ? null : { kind: 'live', pid } });
    this.#watching.get(c.id)?.();
    this.#watching.delete(c.id);
    this.#counting.set(c.id, this.#listen(c.id, agent));
    const job = this.#job(c.task);
    if (job?.attempt) void this.#rejoin(job, job.attempt, agent);
    else if (!c.task && (rejoined || this.#misc.recovered?.includes(c.id))) {
      if (this.#misc.recovered) this.#misc.recovered = this.#misc.recovered.filter(id => id !== c.id);
      void this.#stop(agent, c.id);
    }
    this.#clock(c);
  }
  // A hard shutdown can roll the event sequence back. Reconcile it before resuming the stream.
  async #listen(id: ComputerId, agent: Agent): Promise<void> {
    const here = () => !this.#closing && this.#agents.get(id)?.token === agent.token;
    let last = Infinity;
    while (here()) {
      try { last = await this.#hands.last(agent); break; } catch (e) { if (!(e instanceof HandsError) || e.why !== 'offline') { this.#log('last', e); break; } await this.#rest(1000); }
    }
    if (!here()) return;
    this.#misc.seen[id] = Math.min(last, this.#misc.seen[id] ?? 0);
    this.#watching.get(id)?.();
    this.#watching.set(id, this.#hands.watch(agent, this.#misc.seen[id], (e) => this.#event(id, e)));
    this.#commit();
  }
  /** Reconcile the saved task with the guest after a backend crash. */
  async #rejoin(job: Job, at: Attempt, agent: Agent): Promise<void> {
    // A pause recorded before the crash cannot authorize a new takeover.
    at.paused = false;
    if (job.run?.ending) { this.#halted(job); this.#commit(); void this.#stop(agent, at.computer, at); return; }
    if (!at.began) { await this.#begin(job, at); return; }
    await this.#counting.get(at.computer);
    const now = await this.#patient(job, at, () => this.#hands.now(agent));
    if (now === undefined || !this.#still(job, at)) return;
    if (now?.job === at.id && now.state === 'paused') this.#idle.add(at);
    const over = now === null || now.job !== at.id || ['done', 'failed', 'stopped'].includes(now.state);
    if (!over) {
      await this.#renew(job, at, agent, now);
      if (this.state.trouble?.kind === 'model' && this.#still(job, at) && job.task.state === 'working') await this.#settle(job, at);
    } else if (now?.job !== at.id && job.task.state === 'working' && !this.#book.chores.some((x) => x.kind !== 'plan' && x.task === job.task.id)) { this.#leave(job); this.#requeue(job, 'restarted'); this.#commit(); this.#go(); }
  }

  async #renew(job: Job, at: Attempt, agent: Agent, now: { state: string }): Promise<void> {
    if (job.asking?.kind === 'failed') return;
    if (now.state !== 'needs-token' && this.#relay.kept().includes(job.task.id)) return;
    if (!this.#catalog.find(this.state.models.hands)) {
      // Replacing a token must not change the model of an existing task.
      if (now.state === 'needs-token') {
        this.#failed(job, 'model', '');
        this.#commit();
      }
      return;
    }
    await this.#patient(job, at, () => this.#hands.renew(agent, this.#token(job)));
  }

  async #weigh(taken: ComputerId | null = null): Promise<void> {
    const turn = ++this.#weighs;
    try {
      const got = await Promise.race([this.#machines.memory(), this.#rest(Math.max(5000, 1000 * this.#pace)).then(() => null)]);
      if (taken) this.#owed.delete(taken);
      if (turn < this.#weighed) return;
      this.#weighed = turn;
      if (!got) { this.#free = null; return; }
      const { total, free } = got;
      this.#free = free;
      const ours = this.state.computers.reduce((n, c) => n + (c.state === 'on' || c.state === 'starting' || c.state === 'downloading' ? c.spec.memory : 0), 0);
      const memory = { total: Math.round(total), others: Math.max(0, Math.round(total) - Math.floor(free - this.#promised()) - ours) };
      if (JSON.stringify(memory) !== JSON.stringify(this.state.memory)) this.state.memory = memory;
    } catch (e) { this.#log('memory', e); if (taken) this.#owed.delete(taken); if (turn >= this.#weighed) { this.#weighed = turn; this.#free = null; } }
  }
  async #fresh(need = 0): Promise<void> {
    await this.#weigh();
    if (!this.#ending.size || this.#fits(need)) return;
    await Promise.race([Promise.all(this.#ending), this.#rest(10_000)]);
    await this.#weigh();
  }

  async usage(only: ComputerId | null, part?: keyof Usage): Promise<Usage> {
    const ledger = only === null && part !== 'load';
    if (ledger) void this.#credit();
    const days = ledger ? week(this.#relay, (id) => this.#book.jobs.has(id) || this.#book.gone.has(id)) : [];
    const load = part !== 'days' && this.#ready && !this.#closing
      ? await this.#machines.load(only).catch((e: unknown) => { this.#log('load', e); return null; }) : null;
    return { days, load };
  }
  async #credit(): Promise<void> {
    const was = this.#relay.credit();
    await this.#relay.askCredit();
    if (this.#relay.credit() !== was) this.#commit();
  }
  #tally(): void {
    this.state.usage = { today: today(this.#relay), credit: cents(this.#relay.credit()), memoryLow: this.#free !== null && this.#free - this.#promised() < LOW_MEMORY };
    this.state.spent = Object.fromEntries([...this.state.tasks, ...this.state.cancelled ?? []].flatMap((t) => { const one = this.#relay.spent(t.id); return one ? [[t.id, one]] : []; }));
  }

  #go(): void {
    if (!this.#ready || this.#closing || this.#arranging) return;
    for (const job of this.#book.jobs.values()) {
      if (job.task.state !== 'queued' || !job.pin || this.#computer(job.pin)) continue;
      job.task.computer = null;
      this.#ask(job, { kind: 'computer' }, { kind: 'ask', text: textIn(this.#language(job)).setup.reassign, options: this.state.computers.map((c) => c.name) });
    }

    if (!this.state.trouble) {
      const waiting = this.state.tasks.filter((t) => t.state === 'queued' && !this.#job(t.id)?.first).map((t) => { const j = this.#book.jobs.get(t.id) as Job; return { id: t.id, computer: j.pin, after: j.after }; });
      const free = this.state.computers.filter((c) => c.state === 'on' && c.control === 'ai' && !this.#holding.has(c.id) && !c.task && !this.#leaving.has(c.id) && !this.#stopping.has(c.id) && !this.#keeping.has(c.id)).map((c) => c.id);
      for (const { task, computer } of waiting.length && free.length ? dispatch(waiting, free) : []) { const job = this.#job(task) as Job; this.#again(job, this.#computer(computer) as Computer, false, job.allow); }
      for (const chore of this.#book.chores) void this.#chore(chore);
    }
    else for (const chore of this.#book.chores) if (chore.kind === 'review' && this.#alone(this.#job(chore.task))) void this.#chore(chore);
    this.#commit();
  }

  #wake(): void { if (this.#due().length) void this.#fresh().then(() => { if (this.#closing) return; this.#rouse(); this.#commit(); }); }
  #due(): Job[] { return this.state.tasks.map((t) => this.#book.jobs.get(t.id) as Job).filter((j) => j.task.state === 'queued' && !j.first && !j.after.length); }
  #taken(c: Computer): boolean { return !!this.#job(c.task)?.run; }
  #behind(jobs: Job[]): string[] {
    const up = this.state.computers.filter((c) => c.state === 'on' || c.state === 'starting');
    return jobs.flatMap((j) => {
      if (j.task.state !== 'queued' || j.first || j.after.length) return [];
      const on = j.pin ? up.filter((c) => c.id === j.pin) : up, blocks = on.length > 0 && on.every((c) => this.#taken(c)) ? this.#job(on[0]?.task ?? null) : null;
      return blocks ? [this.#words.behindSteady(j.task.title, on[0]?.name ?? '', blocks.task.title)] : [];
    });
  }
  #rouse(): void {
    const ready = this.#due();
    if (!ready.length) return;
    const off = (c: Computer | null | undefined): c is Computer => c?.state === 'off' && !this.#leaving.has(c.id) && this.#fits(c.spec.memory);
    for (const id of new Set(ready.map((j) => j.pin))) { const c = this.#computer(id); if (off(c)) void this.#boot(c); else if (id && this.#leaving.has(id)) this.#wanted.add(id); }
    // Ongoing tasks do not release their computers automatically.
    const any = ready.filter((j) => !j.pin), need = any.filter((j) => j.run).length + (any.some((j) => !j.run) ? 1 : 0);
    let have = this.state.computers.filter((c) => (c.state === 'on' || c.state === 'starting') && !this.#taken(c)).length;
    for (const c of this.state.computers) if (have < need && off(c)) { void this.#boot(c); have += 1; }
    const [closing] = this.#leaving;
    if (need && !have && closing) this.#wanted.add(closing);
  }

  #attempt(job: Job, c: Computer, { keeps, paused, touched, allow }: { keeps: boolean; paused: boolean; touched: string | undefined; allow: number | undefined }): Attempt {
    job.tries += 1;
    return { id: `${job.task.id}-${job.tries}`, computer: c.id, began: false, keeps, paused, ...(touched === undefined ? {} : { touched }), ...(allow === undefined ? {} : { allow }) };
  }
  #again(job: Job, c: Computer, keeps: boolean, allow?: number): void {
    const voice = this.#voice(job);
    const { task } = job, { steady } = task;
    if (steady) { keeps ||= job.tries > 0 && job.where === c.id; job.past = []; job.held = 0; job.task.steps = []; steady.trips += 1; }
    const touched = keeps ? job.attempt?.touched : undefined;
    const at = this.#attempt(job, c, { keeps, paused: false, touched, allow });
    job.attempt = at;
    this.#book.chores = this.#book.chores.filter((x) => x.kind !== 'round' || x.task !== task.id);
    job.handed = job.said = job.opened = job.allow = undefined;
    if (allow !== 0) job.kept = undefined;
    job.where = c.id;
    if (allow === undefined) job.doubled = undefined;
    if (!keeps) { job.showed = false; job.past = []; job.held = 0; task.steps = []; job.back = 0; job.hints = []; job.busy = []; job.touched = false; }
    if (c.task !== task.id) { c.task = task.id; c.clock = { spent: 0, since: null }; }
    Object.assign(task, { state: 'working', computer: c.id, question: null, line: steady && steady.trips > 1 ? voice.lines.next : voice.lines.starting });
    if (steady) delete steady.now;
    this.#steps(job, this.#carryOn(job, [{ text: task.line, state: 'doing', note: null }]));
    task.files = this.#files(job, keeps ? 'fixing' : 'writing');
    this.#toEnd(task);
    this.#recent.set(task.id, { ...quiet(), at: Date.now(), looked: Date.now() });
    this.#clock(c);
    this.#commit();
    void this.#begin(job, at);
  }

  #begin(job: Job, at: Attempt): Promise<void> {
    const work = this.#give(job, at).finally(() => { this.#giving.delete(at); });
    this.#giving.set(at, work);
    return work;
  }
  async #give(job: Job, at: Attempt): Promise<void> {
    const agent = this.#agents.get(at.computer);
    if (!agent) return;
    const later = () => { if (!this.#still(job, at) || (!this.#held(at.computer) && !this.#yours(job))) return false; at.paused = true; this.#commit(); return true; };
    await this.#counting.get(at.computer);
    if (later()) return;
    try {
      const left = await this.#patient(job, at, () => this.#hands.now(agent));
      if (!this.#still(job, at)) return;
      if (left?.job === at.id) {
        await this.#renew(job, at, agent, left);
        if (!this.#still(job, at)) return;
        at.began = true;
        delete job.here?.files;
        this.#commit();
        await this.#settle(job, at);
        return;
      }
      if (left && !['done', 'failed', 'stopped'].includes(left.state)) await this.#patient(job, at, () => this.#hands.stop(agent, left.job));
      this.#calmNow.add(at);
      const names: string[] = [];
      const mine: string[] = [], about: string[] = [], given: string[] = [];
      let stays = new Set<string>();
      if (job.plain) { if (!at.keeps) stays = await this.#makeRoom(job, at, agent); }
      else if (!at.keeps && !(this.#sits(job, at) && await this.#patient(job, at, () => this.#roomy(job, agent)))) await this.#patient(job, at, () => this.#hands.tidy(agent));
      for (const input of job.inputs) {
        if (!this.#still(job, at)) return;
        const from = 'user' in input ? this.#given(input.user, input.name) : this.#out(input.task, input.name);
        if (!stays.has(input.name)) await this.#patient(job, at, () => this.#hands.put(agent, input.name, from).catch((e: unknown) => { if (!(e instanceof HandsError && e.why === 'exists')) throw e; }));
        // Saving under the same name edits a working copy, leaving the original intact.
        if (job.plain && 'task' in input) mine.push(input.name);
        else if (!job.makes.includes(input.name)) names.push(input.name);
        else if ('task' in input) { mine.push(input.name); about.push(this.#job(input.task)?.text ?? ''); }
        else given.push(input.name);
      }
      if (job.plain) { if (!at.keeps) { const had = await this.#patient(job, at, () => this.#hands.everywhere(agent)); if (had && this.#still(job, at)) Object.assign(job, { had, here: { computer: at.computer, since: Date.now(), trip: at.id, files: [] } }); } }
      else if (deed(job) && !job.run && !at.keeps) { const had = await this.#patient(job, at, () => this.#hands.everywhere(agent)); if (had) job.had = had.map(({ name, size }) => ({ name, size })); }
      if (!at.keeps) for (const input of job.inputs) if (job.makes.includes(input.name) && this.#still(job, at)) await this.#keepWas(job, agent, input.name);
      if (!this.#still(job, at)) return;
      const info = this.#catalog.find(this.state.models.hands);
      if (!info) throw new Error('no model');
      const made = job.plain && at.keeps && !job.run ? await this.#patient(job, at, async () => { const [now, here] = await Promise.all([this.#newFiles(job, agent), this.#hands.files(agent)]); return now.map((x) => x.name).filter((x) => here.some((f) => f.name === x)); }) ?? [] : job.makes;
      if (!this.#still(job, at)) return;
      const order: Order = {
        id: at.id, language: this.#language(job), text: [job.run || job.plain ? job.text : fullText(job), ...added([...(job.notes ?? []), ...newComputerNote(job, at.computer), ...(job.plain && mine.length ? [`Earlier outputs are in the work folder: ${mine.join('、')}`] : []), ...(job.run ? steadyText(job) : []), ...this.#oldOnes(job, at), ...this.#earlier(job, at), ...(given.length ? [onIt(given)] : []), ...(at.touched === undefined ? [] : [touchedNote(at.touched)])])].join('\n\n'), files: names, ...(at.allow === 0 ? { look: true } : job.task.steady ? { steady: true } : {}), model: { name: info.upstream, token: this.#token(job), points: info.points },
        previous: job.run ? null : at.keeps ? { text: job.text, files: made, reason: job.reasons.join('\n') }
          : mine.length && !job.plain ? { text: about.join('\n\n'), files: mine, reason: 'Edit this file as specified in the task above.' } : null,
      };
      if (later()) return;
      const late: string[] = [];
      delete job.here?.files;
      this.#handing.set(at.id, late);
      this.#calmNow.delete(at);
      await this.#patient(job, at, () => this.#hands.start(agent, order).catch(async (e: unknown) => { if ((await this.#hands.now(agent))?.job !== at.id) throw e; }));
      if (!this.#still(job, at)) {
        if (!this.#stopping.has(at.computer)) await this.#hands.stop(agent, at.id).catch(() => {});
        return;
      }
      at.began = true;
      delete at.touched;
      this.#handing.delete(at.id);
      for (const text of late) this.#pass(job, at, text);
      this.#commit();
      await this.#settle(job, at);
    } catch (e) {
      this.#handing.delete(at.id);
      this.#log('begin', e);
      if (this.#still(job, at)) { this.#stuck(job, this.#voice(job).notGiven(this.#computer(at.computer)?.name ?? '')); this.#commit(); }
    }
  }

  async #makeRoom(job: Job, at: Attempt, agent: Agent): Promise<Set<string>> {
    const there = await this.#patient(job, at, () => this.#hands.files(agent)), stays = new Set<string>();
    if (!there) return stays;
    const line = this.#line(job), twins = this.#twins(job);
    const away = new Set([...this.#own(job, at, there), ...twins.flatMap((x) => this.#own(x, at, there).filter((n) => !line.has(x.task.id) || names(job.text, n)))]), again = [...away];
    job.inputs = job.inputs.filter((i) => !('task' in i && away.has(i.name) && twins.some((x) => x.task.id === i.task)));
    for (const i of job.inputs) {
      const f = there.find((x) => x.name === i.name);
      if (f && ('task' in i && this.#madeHere(job, at, i.task, f) || this.#placed(job, at, f))) { stays.add(i.name); away.delete(i.name); }
      else if (f || there.some((x) => x.name.startsWith(`${i.name}/`))) away.add(i.name);
    }
    if (!away.size) return stays;
    const own = again.filter((n) => away.has(n));
    await this.#patient(job, at, () => this.#hands.tidy(agent, [...away]));
    if (own.length && this.#still(job, at)) { at.aside = own; this.#toldAside(job, own); }
    const left = stays.size ? await this.#patient(job, at, () => this.#hands.files(agent)) : [];
    return new Set([...stays].filter((n) => left?.some((f) => f.name === n)));
  }
  #others(job: Job, computer: ComputerId, since: number): Job[] { return [...this.#book.jobs.values(), ...this.#book.gone.values()].filter((x) => x !== job && x.here?.computer === computer && x.here.since > since); }
  #twins(job: Job): Job[] { return [...this.#book.jobs.values(), ...this.#book.gone.values()].filter((x) => x !== job && x.plain && x.text === job.text); }
  #line(job: Job): Set<TaskId> {
    const line = new Set<TaskId>(), up = (x: Job | null | undefined): void => { for (const id of x ? [...(x.follows ? [x.follows] : []), ...(x.learns ?? []), ...takes(x).map((t) => t.from)] : []) if (!line.has(id)) { line.add(id); up(this.#job(id) ?? this.#book.gone.get(id)); } };
    up(job);
    return line;
  }
  #own(job: Job, at: Attempt, there: Listed[]): string[] {
    const { here, had = [] } = job;
    if (here?.computer !== at.computer || here.trip === at.id) return [];
    const made = here.files ?? (this.#others(job, at.computer, here.since).length ? [] : leftBy(had, there));
    const mine = there.filter((f) => made.some((x) => same(x, f)) && !had.some((x) => x.name === f.name)), top = (f: Listed) => f.name.split('/')[0] as string;
    return [...new Set(mine.map(top))].filter((n) => safeName(n) && there.every((f) => top(f) !== n || mine.includes(f)));
  }
  #placed(job: Job, at: Attempt, f: Listed): boolean { return job.here?.computer === at.computer && !!job.had?.some((x) => same(x, f)); }
  #madeHere(job: Job, at: Attempt, from: TaskId, f: Listed): boolean {
    const x = this.#job(from);
    if (x?.where !== at.computer) return false;
    const { here } = x, touched = (since: number) => this.#others(x, at.computer, since).some((y) => y !== job && (y.inputs.some((i) => i.name === f.name) || y.here?.files?.some((z) => z.name === f.name)));
    if (!here) return !touched(x.task.finishedAt ?? 0);
    return here.computer === at.computer && !!here.files?.some((z) => z.name === f.name) && (here.files.some((z) => same(z, f)) || !touched(here.since));
  }
  async #leaves(job: Job, agent: Agent): Promise<void> {
    const { here } = job;
    if (!job.plain || !here || here.files) return;
    const there = await this.#hands.files(agent);
    if (job.here === here) here.files ??= leftBy(job.had ?? [], there);
  }
  #toldAside(job: Job, names: string[]): void {
    const { state } = this, words = this.#voice(job).aside(names), said = state.talk.find((m) => m.id === job.retold);
    delete job.retold;
    if (!said) { this.#say(this.#voice(job).asideAlone(job.task.title, names), job.task.id); this.#commit(); return; }
    if (state.headline?.text === said.text) state.headline = { ...state.headline, text: said.text + words };
    state.talk = state.talk.map((m) => m === said ? { ...m, text: m.text + words } : m);
    this.#commit();
  }
  #oldOnes(job: Job, at: Attempt): string[] {
    if (!job.plain || at.keeps) return [];
    const before = this.#twins(job).filter((x) => x.here?.computer === at.computer).flatMap((x) => x.here?.files ?? []);
    const old = (job.here?.trip === at.id ? job.had ?? [] : []).filter((f) => !ELSEWHERE.test(f.name) && !job.inputs.some((i) => i.name === f.name) && (names(job.text, f.name) || before.some((x) => x.name === f.name))).map((f) => f.name);
    return [...(at.aside ? [`Files from the previous attempt (${at.aside.map((n) => `“${n}”`).join('、')}) are in the previous work folder. Start a fresh copy.`] : []), ...(old.length ? [oldNote(old.slice(0, 10))] : [])];
  }
  #sits(job: Job, at: Attempt): boolean { return !!job.follows && this.#job(job.follows)?.where === at.computer; }
  async #roomy(job: Job, agent: Agent): Promise<boolean> {
    const there = new Set((await this.#hands.files(agent)).map((f) => f.name));
    return !job.inputs.some((i) => there.has(i.name) && !('task' in i && i.task === job.follows));
  }
  #earlier(job: Job, at: Attempt): string[] {
    const over = (x: Job | null): boolean => !!at.aside && !!x && x.text === job.text, last = job.follows ? this.#job(job.follows) : null, from = over(last) ? null : last, parts: string[] = [];
    if (from) parts.push(`${this.#sits(job, at) ? `Continue “${from.task.title}” on this computer. Inspect the current screen before proceeding. Keep windows open and skip completed actions.` : `Continue “${from.task.title}” on a different computer. Reopen any pages you need and restore the necessary settings.`}\n“${from.task.title}” requested:\n${from.text}${from.said ? `\nFinal worker statement:\n${from.said}` : ''}`);
    const { steady } = job.task;
    if (steady && steady.trips > 1) parts.push(`Ongoing task. Completed rounds: ${steady.trips - 1}. Inspect the screen and continue from the current state. Keep everything open.${steady.far ? `\nPrevious progress: ${steady.far}` : ''}${job.reasons.length ? `\nWatch for: ${job.reasons.join('；')}` : ''}`);
    else if (deed(job) && job.tries > 1) parts.push(`An earlier attempt may have partially succeeded. Check the current page or settings first. Only fill gaps and correct mistakes. Never repeat completed actions. ${job.sends?.length ? `Earlier submission clicks may or may not have succeeded. Do not repeat them: ${[...new Set(job.sends.map((x) => x.what))].join('；')}.` : ''}${at.allow === 0 ? ' Only show the result this time. Submit nothing.' : ' Proceed only if you can confirm the action did not succeed. When in doubt stop and ask the user. Edit the original entry first. If the site requires deleting it or submitting a new entry, ask the user first.'}`);
    else if (at.allow === 0) parts.push('Only show the result this time. Submit nothing and never restart the task.');
    if (job.plain) { for (const id of job.learns ?? []) { const x = this.#job(id); if (x?.said && x !== from && !over(x)) parts.push(`The prerequisite “${x.task.title}” is complete. Final worker statement:\n${x.said}`); } }
    else for (const id of job.learns ?? []) { const x = this.#job(id), answer = x?.task.result?.answer; if (x && answer) parts.push(`Use the answer from “${x.task.title}” exactly as given, including all numbers and names${x.accepted ? ' (accepted by the user without review)' : ' (verified)'}:\n${answer}`); }
    return parts;
  }

  async #keepWas(job: Job, agent: Agent, name: string): Promise<void> {
    if (this.#was(job, name)) return;
    const drop = () => { if (this.#job(job.task.id)?.task.state === 'done' || !this.#job(job.task.id)) this.#noWas(job); };
    const to = folder(this.#data, 'tasks', job.task.id, 'before', String(job.makes.indexOf(name)));
    try {
      const reading = this.#hands.read(agent, name, to);
      void reading.then(drop, drop);
      const got = await Promise.race([reading, this.#rest(60_000).then(() => null)]);
      if (got && this.#job(job.task.id)) writeFileSync(join(to, 'read.json'), JSON.stringify({ name, text: got.text, cut: got.cut, pictures: got.pictures.map((p) => basename(p)) }));
    } catch (e) { this.#log('before', e); }
  }
  #noWas(job: Job): void { try { files.wipe(join(this.#data, 'tasks', job.task.id, 'before')); } catch (e) { this.#log('wipe', e); } }
  #was(job: Job, name: string): Seen | null {
    const at = join(this.#data, 'tasks', job.task.id, 'before', String(job.makes.indexOf(name)));
    try { const got = JSON.parse(readFileSync(join(at, 'read.json'), 'utf8')) as Seen; return got.name === name ? { ...got, pictures: got.pictures.map((p) => join(at, p)) } : null; } catch { return null; }
  }

  async #settle(job: Job, at: Attempt): Promise<void> {
    if (this.state.trouble || this.#computer(at.computer)?.control !== 'ai') await this.#pause(job, at);
    await this.#onward(job, at);
  }
  async #onward(job: Job, at: Attempt): Promise<void> {
    if (at.paused && !this.state.trouble && !this.#held(at.computer) && this.#still(job, at) && !this.#yours(job)) await this.#resume(job, at, { touched: false, note: '' });
  }

  async #patient<T>(job: Job, at: Attempt, doing: () => Promise<T>): Promise<T | undefined> {
    while (this.#still(job, at)) {
      try { return await doing(); } catch (e) { if (!(e instanceof HandsError) || e.why !== 'offline') throw e; await this.#rest(1000); }
    }
    return undefined;
  }
  #still(job: Job, at: Attempt): boolean { return !this.#closing && !job.run?.ending && job.attempt === at && this.#book.jobs.has(job.task.id) && this.#agents.has(at.computer); }
  #allowance(job: Job): { calls: number; usd: number } { return { calls: Math.max(1, job.limit.calls - (job.run?.asked ?? 0)), usd: Math.max(0.001, job.limit.usd - (job.run?.watched ?? 0)) }; }
  // Count calls when prices are unavailable. Resuming or switching models must preserve usage.
  #checkPrice(job: Job): void {
    if (job.task.byCalls || this.#catalog.find(this.state.models.hands)?.usd !== null) return;
    if (job.run) {
      job.run.step.calls = 300;
      job.limit.calls = Math.min(job.limit.calls, this.#calls(job) + job.run.step.calls);
    }
    job.task.byCalls = { calls: this.#calls(job), stop: job.limit.calls };
  }
  #token(job: Job): string { this.#checkPrice(job); return this.#relay.issue({ holder: job.task.id, model: this.state.models.hands, ...this.#allowance(job), keep: true }); }

  /** Neither handing back control nor reconnecting implies permission to resume or spend more. */
  #yours(job: Job): boolean { return ['watch', 'limit'].includes(job.asking?.kind ?? ''); }
  #waiting(job: Job): boolean { return !!job.run && job.asking?.kind === 'watch' || ['failed', 'limit', 'accept', 'lost'].includes(job.asking?.kind ?? ''); }
  #requeue(job: Job, why: 'restarted' | 'moved' | null, lost: string | null = null): void {
    const { task } = job;
    const waits = why !== null && this.#waiting(job);
    const accept = waits && job.asking?.kind === 'accept';
    if (accept) job.handed = job.attempt?.id ?? job.handed;
    if (!waits) this.#over(job);
    if (job.run && why !== 'moved' && ['on', 'starting', 'off'].includes(this.#computer(job.where ?? null)?.state ?? '')) job.pin ??= job.where ?? null;
    this.#forget(job);
    this.#relay.revoke(task.id);
    job.allow = why === null ? undefined : this.#allowed(job);
    job.attempt = null;
    if (!accept) Object.assign(job, { past: [], reasons: [], back: 0 });
    if (waits) {
      task.computer = job.pin;
      if (job.asking?.kind === 'limit') this.#stuck(job, this.#voice(job).limitLost(lost), 'limit');
      return;
    }
    Object.assign(task, { state: 'queued', computer: job.pin, steps: [], line: '', redo: why });
    task.files = this.#files(job, 'unfinished');
    this.#toFront(task);
    if (job.submitted) this.#ask(job, { kind: 'again' }, { kind: 'again', text: this.#voice(job).submitted(job.submitted), options: [] });
  }
  #redoes({ task, asking, submitted, run }: Job): boolean { return !submitted && (task.state === 'working' || task.state === 'asking' && (asking?.kind === 'hands' || asking?.kind === 'watch' && !run)); }
  #leave(job: Job): void {
    const c = this.#at(job);
    if (c) this.#bank(job, c);
    if (c) Object.assign(c, { task: null, clock: null, ...(c.control === 'paused' ? { control: 'ai' } : {}) });
  }
  #forget(job: Job): void {
    this.#book.chores = this.#book.chores.filter((x) => x.kind === 'plan' || x.task !== job.task.id);
    this.#recent.delete(job.task.id);
  }

  #bank(job: Job, c: Computer): void {
    const { steady } = job.task;
    if (c.task === job.task.id && c.clock) {
      const spent = c.clock.spent + (c.clock.since === null ? 0 : Math.max(0, Date.now() - c.clock.since));
      if (steady) steady.before += spent;
      else job.task.elapsed = (job.task.elapsed ?? 0) + spent;
    }
  }
  #lasted(job: Job): number {
    const clock = this.#at(job)?.clock;
    return (job.task.steady?.before ?? 0) + (clock ? clock.spent + (clock.since === null ? 0 : Math.max(0, Date.now() - clock.since)) : 0);
  }
  #halt(job: Job, why: 'you' | 'reached'): void {
    const { run, task, attempt } = job;
    if (!run || run.ending) return;
    const c = this.#at(job), agent = c && this.#agents.get(c.id), held = !!c && this.#held(c.id), lost = job.asking?.kind === 'lost';
    run.ending = why;
    this.#over(job);
    this.#showSpent(job);
    for (const x of this.#book.chores) { const holder = x.kind !== 'plan' && x.task === task.id && this.#running.get(x.id); if (holder) this.#relay.revoke(holder); }
    this.#relay.revoke(`boss/watch-${task.id}~${run.looks}`);
    this.#forget(job);
    this.#relay.revoke(task.id);
    const stopping = !lost && c && agent && attempt ? this.#stop(agent, c.id, attempt) : null;
    Object.assign(task, { state: 'working', line: this.#voice(job).lines.ending });
    this.#commit();
    void (async () => {
      // Report the stop only after confirmation or a restart.
      await stopping;
      if (this.#closing || !this.#book.jobs.has(task.id) || task.state === 'done') return;
      const raw = agent && attempt && !held ? await Promise.race([this.#hands.shot(agent, null).then((b) => Buffer.from(b), () => null), this.#rest(8000).then(() => null)]) : null;
      if (this.#closing || !this.#book.jobs.has(task.id)) return;
      if (raw && !(c && this.#held(c.id))) this.#snap(job, raw);
      this.#halted(job);
      if (lost && c?.state === 'on' && c.control !== 'you') void this.#restart(c);
      this.#commit();
      this.#go();
    })().catch((e: unknown) => this.#log('halt', e));
  }
  #halted(job: Job): void {
    const { steady } = job.task, voice = this.#voice(job);
    if (steady) this.#finish(job, voice.steadySum(voice.took(this.#lasted(job)), steady.far, job.did));
  }
  #snap(job: Job, raw: Buffer): void {
    const { run, attempt, task } = job, name = run?.shot ?? attempt?.id;
    if (!run || !name) return;
    try { folder(this.media, task.id, name); remakeScreen(raw, join(this.media, task.id, name, 'screen.png')); run.shot = name; } catch (e) { this.#log('snap', e); }
  }
  #carry(job: Job, text: string): boolean {
    const { run } = job, c = this.#at(job), now = this.#recent.get(job.task.id);
    if (!run || run.ending) return !!run?.ending;
    if ((now?.all ?? 0) >= STEADY_ACTIONS && now?.fine) run.fails = 0;
    if (this.#broke(job)) { this.#askLimit(job); return true; }
    run.fails += 1;
    if (run.fails >= STEADY_FAILS || !c || c.state !== 'on') return false;
    job.reasons = [`Previous round interrupted: ${text.replace(zh.restartNotice, '').slice(0, 200)}`];
    this.#log('carry', `${job.task.id} ${run.fails}`);
    this.#again(job, c, true);
    return true;
  }
  #keepUp(t: Task): void {
    const job = this.#job(t.id);
    if (!job?.run || t.state !== 'working' || job.run.ending || !job.attempt) return;
    const r = this.#recent.get(t.id) ?? { ...quiet(), at: Date.now(), looked: Date.now(), plan: t.steps };
    this.#recent.set(t.id, r);
    if (t.steady && r.now && job.did !== undefined && job.did !== t.steady.did && Date.now() - (r.told ?? 0) >= TELL / this.#pace) { r.told = Date.now(); Object.assign(t.steady, { now: r.now, did: job.did }); this.#commit(); }
    const spent = this.#spent(job), shown = Math.round(spent * 100) / 100;
    if (t.steady && (t.steady.usd !== shown || t.byCalls && t.byCalls.calls !== this.#calls(job))) { this.#showSpent(job); this.#commit(); }
    if (this.#broke(job)) { this.#fullUp(job); return; }
    if (this.#alone(job)) return;
    if (r.stale || r.count >= STEADY_ACTIONS || Date.now() - r.since >= STEADY_LOOK / this.#pace) { if (this.#glance(t.id, `Routine check after ${r.count} actions`)) Object.assign(r, { since: Date.now(), count: 0 }); }
  }
  #fullUp(job: Job): void {
    const at = job.attempt, { task } = job;
    if (this.#filling.has(task.id)) return;
    if (!at || at.paused || !at.began) { this.#askLimit(job); return; }
    this.#filling.add(task.id);
    void this.#pause(job, at).then(async (quiet) => {
      if (!this.#still(job, at) || task.state !== 'working' || job.run?.ending) return;
      if (!this.#broke(job)) {
        this.#showSpent(job);
        if (this.#ended.has(at)) { if (!this.#carry(job, 'The spending limit was reached. Funds are available again.')) this.#askLimit(job); } else await this.#onward(job, at);
        this.#commit();
        return;
      }
      this.#askLimit(job);
      if (quiet) return;
      // Revoke the token before retrying a failed stop. Restart the computer as a last resort.
      const agent = this.#agents.get(at.computer);
      this.#relay.revoke(task.id);
      if (agent) void this.#stop(agent, at.computer, at);
    }).catch((e: unknown) => this.#log('full', e)).finally(() => { this.#filling.delete(task.id); });
  }
  #askLimit(job: Job): void {
    if (job.asking?.kind === 'limit') return;
    this.#showSpent(job);
    this.#ask(job, { kind: 'limit' }, { kind: 'limit', text: job.task.byCalls ? this.#callLimit(job) : this.#voice(job).steadyLimit(job.task.title, this.#words.took(this.#lasted(job)), this.#spent(job)), options: [] });
    this.#commit();
  }
  #callLimit(job: Job): string {
    const used = this.#relay.spent(job.task.id);
    return this.#voice(job).callLimit(job.task.title, this.#calls(job), used ? used.in + used.out : null);
  }
  #showSpent(job: Job): void {
    if (job.task.byCalls) job.task.byCalls = { calls: this.#calls(job), stop: job.limit.calls };
    if (job.task.steady) job.task.steady.usd = Math.round(this.#spent(job) * 100) / 100;
  }
  #broke(job: Job): boolean { return this.#calls(job) >= job.limit.calls || this.#spent(job) >= job.limit.usd; }
  #calls(job: Job): number {
    const round = this.#book.chores.find((x) => x.kind === 'round' && x.task === job.task.id), holder = round && this.#running.get(round.id);
    return this.#relay.used(job.task.id).calls + (job.run?.asked ?? 0) + (holder ? this.#relay.used(holder).calls - (this.#counted.get(holder)?.calls ?? 0) : 0);
  }
  #spent(job: Job): number {
    const { id } = job.task, usd = (holder: string | undefined) => holder ? this.#relay.used(holder).usd : 0;
    if (!job.run) return usd(id);
    const round = this.#book.chores.find((x) => x.kind === 'round' && x.task === id), holder = round && this.#running.get(round.id);
    return usd(id) + job.run.watched + (this.#glancing.has(id) ? usd(`boss/watch-${id}~${job.run.looks}`) : 0) + (round ? usd(holder) - (this.#counted.get(holder ?? '')?.usd ?? 0) : 0);
  }
  #blinded(job: Job, out: boolean): boolean {
    const n = (job.blind?.n ?? 0) + 1, told = job.blind?.told ?? false, until = job.task.steady?.until;
    if (until && !untilTold(until) && (out || n >= BLIND)) { delete job.blind; return true; }
    job.blind = { n, told: told || out || n >= BLIND };
    if (!told && job.blind.told) this.#say(this.#voice(job).blind(job.task.title, out ? 'limit' : 'other'), job.task.id);
    return false;
  }
  #askBlind(job: Job): void { this.#ask(job, { kind: 'watch' }, { kind: 'ask', text: this.#voice(job).steadyBlind(job.task.title, job.task.steady?.until ?? ''), options: this.#words.goOn }); }
  #saw(job: Job, look: SteadyLook): string | null {
    const { run, task } = job, { steady } = task;
    if (!run || !steady) return null;
    const c = this.#at(job);
    if (c) this.#clock(c);
    steady.looked = { at: Date.now(), said: look.seen.trim().slice(0, 300) };
    if (look.far.trim()) steady.far = excerpt(look.far.trim().replace(/。$/, ''), this.#language(job) === 'en' ? 140 : 60);
    const news = look.news.trim();
    if (news && !run.told.includes(news)) { run.told = [...run.told, news].slice(-8); this.#say(this.#voice(job).steadyNews(task.title, news), task.id); }
    if (look.result === 'reached') { this.#halt(job, 'reached'); return null; }
    if (look.result === 'hint') { run.fine = 0; return look.hint; }
    run.fine += 1;
    if (run.fine >= 3) job.hints = [];
    return null;
  }
  async #round(job: Job, at: Attempt, boss: Boss, here: () => boolean): Promise<boolean> {
    const agent = this.#agents.get(at.computer), { steady } = job.task;
    if (!agent) throw new HandsError('offline');
    if (!steady || job.task.state !== 'working') return true;
    const turned = this.#since(job), { text } = job, { until } = steady;
    const [page, raw] = await Promise.all([this.#hands.page(agent), this.#hands.shot(agent, null).then((b) => Buffer.from(b), (e: unknown) => { if (e instanceof HandsError && e.why === 'offline') throw e; return null; })]);
    if (!here() || this.#held(at.computer) || turned()) return false;
    const r = this.#recent.get(job.task.id) ?? quiet();
    if (raw) this.#snap(job, raw);
    const look = await boss.steady({ text: job.text, until: steady.until, rules: job.task.rules, hints: job.hints, told: job.run?.told ?? [], far: steady.far, why: 'Round complete. Check the stop condition.', steps: r.plan.length ? r.plan : job.task.steps, actions: r.actions, said: job.said ?? '', page, same: null, screen: raw && shotUrl(raw), touched: job.touched ?? false });
    if (!here() || job.attempt !== at) return true;
    if (this.#held(at.computer) || turned() || job.text !== text || steady.until !== until) return false;
    const hint = this.#saw(job, look);
    delete job.blind;
    if (job.run?.ending) return true;
    if (job.task.state !== 'working') { if (hint) job.hints = [...job.hints, hint]; return true; }
    if (hint && look.same_as > 0) { this.#forget(job); this.#ask(job, { kind: 'watch' }, { kind: 'ask', text: look.tell.trim(), options: this.#words.goOn }); return true; }
    if (hint) job.hints = [...job.hints, hint];
    this.#onwards(job, hint);
    return true;
  }
  #onwards(job: Job, hint: string | null): void {
    const c = this.#at(job), idle = (this.#recent.get(job.task.id)?.all ?? 0) < (this.#alone(job) ? FEW : 1);
    if (idle && !this.#carry(job, 'You stopped without taking action. Resume the task now.')) { this.#stuck(job, this.#alone(job) ? this.#fallback(job).littleProgress : this.#fallback(job).noProgress); return; }
    if (idle || !c) return;
    if (job.run) job.run.fails = 0;
    job.reasons = hint ? [hint] : [];
    if (this.#broke(job)) { this.#askLimit(job); this.#forget(job); return; }
    this.#forget(job);
    this.#again(job, c, true);
  }

  #cancel(job: Job): void | Promise<void> {
    if (job.run && job.tries > 0) { this.#halt(job, 'you'); return; }
    const { task, attempt } = job;
    if (task.kind === 'setup') {
      const c = this.#computer(task.computer);
      if (c) return this.#discard(c, 'cancelled');
      this.#endSetup(task);
      return;
    }
    const c = this.#at(job), agent = c && this.#agents.get(c.id);
    const lost = job.asking?.kind === 'lost';
    this.#over(job);
    for (const x of this.#book.chores) { const holder = x.kind !== 'plan' && x.task === task.id && this.#running.get(x.id); if (holder) this.#relay.revoke(holder); }
    this.#relay.revoke(`boss/watch-${task.id}`);
    this.#forget(job);
    this.#leave(job);
    this.#relay.revoke(task.id);
    job.attempt = null;
    this.state.tasks = this.state.tasks.filter((t) => t !== task);
    this.#book.jobs.delete(task.id);
    this.#noWas(job);
    const flag = c?.flag ?? 'teal', held = c?.control === 'you';
    if (!attempt?.began && !task.steps.some((s) => s.state === 'done')) task.steps = [];
    Object.assign(task, { state: 'cancelled', computer: c?.id ?? null, waitsFor: null, line: '', redo: null, finishedAt: Date.now(), files: [], result: { summary: '', preview: '', look: 'flat', flag, where: c?.name ?? null, plain: true } } satisfies Partial<Task>);
    this.#book.gone.set(task.id, job);
    this.state.cancelled = [...this.state.cancelled ?? [], task];
    const cancelled = gives(job).includes('deed') ? this.#words.cancelledDeed(task.title, c?.name ?? null, job.makes.length > 0) : job.makes.length ? this.#words.cancelled(task.title, c?.name ?? null) : this.#words.cancelled(task.title, null);
    if (task.result && c) task.result.summary = cancelled;
    this.#say(cancelled, null, { folded: [task.id] });
    if (lost && c?.state === 'on' && c.control !== 'you') void this.#restart(c);
    else if (c && agent && attempt) {
      if (attempt.began) this.#keeping.set(c.id, attempt);
      void this.#stop(agent, c.id, attempt).then(() => attempt.began ? this.#keepLeft(job, agent, attempt, held) : undefined).catch((e: unknown) => this.#log('left', e)).finally(() => { if (this.#keeping.get(c.id) === attempt) { this.#keeping.delete(c.id); this.#commit(); this.#go(); } });
    }
    for (const x of this.#book.jobs.values()) {
      if (!x.after.includes(task.id)) continue;
      x.after = x.after.filter((a) => a !== task.id);
      this.#waits(x);
      const lost = x.inputs.find((i) => 'task' in i && i.task === task.id);
      const learnt = x.learns?.includes(task.id);
      if (learnt) x.learns = x.learns?.filter((a) => a !== task.id) ?? [];
      if (lost) this.#ask(x, { kind: 'gone' }, { kind: 'ask', text: this.#voice(x).goneText(task.title, lost.name), options: this.#words.gone });
      else if (learnt) this.#ask(x, { kind: 'gone' }, { kind: 'ask', text: this.#voice(x).goneAnswer(task.title), options: this.#words.gone });
      else if (x.follows === task.id) this.#ask(x, { kind: 'gone' }, { kind: 'ask', text: this.#voice(x).goneFollow(task.title), options: this.#words.gone });
    }
  }
  async #keepLeft(job: Job, agent: Agent, at: Attempt, held: boolean): Promise<void> {
    const { task } = job;
    let late = false;
    const over = () => late || this.#closing || this.#book.gone.get(task.id) !== job;
    const shot = () => held || this.#held(at.computer);
    const all = await Promise.race([this.#bring(job, at, agent, over, shot), this.#rest(20_000).then(() => null)]);
    late = true;
    if (!all || !task.result || this.#closing || this.#book.gone.get(task.id) !== job) return;
    const from = join(this.#data, 'tasks', task.id, at.id), media = (file: string) => { const x = `${task.id}/${at.id}/${file}`; return existsSync(join(this.media, x)) ? x : ''; };
    for (const name of all.got) files.keepCopy(join(from, name), this.#out(task.id, name));
    for (const x of ['', '-read']) try { files.wipe(from + x); } catch (e) { this.#log('wipe', e); }
    const screen = media('screen.png');
    task.files = all.got.map((name): TaskFile => ({ id: this.#book.id('f'), name, kind: kindOf(name), state: 'ready' }));
    Object.assign(task.result, { preview: all.got.length ? media('1.png') : screen, ...(screen ? { screen } : {}) });
  }
  #revive(job: Job): void {
    const { task } = job, more = job.run?.step ?? LIMIT, has = (id: TaskId) => this.#book.jobs.has(id);
    this.#book.gone.delete(task.id);
    this.state.cancelled = (this.state.cancelled ?? []).filter((t) => t !== task);
    Object.assign(job, { past: [], held: 0, back: 0, reasons: [], hints: [], busy: [], noes: undefined, brushed: undefined, asking: null, attempt: null, submitted: null, showed: false, touched: false, accepted: false, handed: undefined, said: undefined, opened: undefined, kept: undefined, allow: undefined, first: undefined, limit: { calls: this.#calls(job) + more.calls, usd: this.#spent(job) + more.usd }, ...(job.plain ? { makes: [] } : {}) });
    if (!this.#computer(job.pin)) job.pin = null;
    job.inputs = job.inputs.filter((i) => !('task' in i) || has(i.task));
    job.after = job.after.filter((id) => has(id) && this.#job(id)?.task.state !== 'done');
    if (job.follows && !has(job.follows)) job.follows = undefined;
    if (task.steady) task.steady.stopAt = Math.round(job.limit.usd * 100) / 100;
    delete task.elapsed;
    Object.assign(task, { state: 'queued', computer: job.pin, question: null, line: '', steps: [], finishedAt: null, result: null, redo: null } satisfies Partial<Task>);
    task.files = this.#files(job, 'unfinished');
    this.#book.jobs.set(task.id, job);
    this.state.tasks = [...this.state.tasks, task];
    this.#waits(job);
    this.#say((deed(job) && job.tries > 0 ? this.#words.retryDeed : this.#words.retry)(task.title), task.id);
    job.retold = this.state.talk.at(-1)?.id;
  }
  async #stop(agent: Agent, computer: ComputerId, at?: Attempt): Promise<void> {
    const stop = { since: Date.now() };
    this.#stopping.set(computer, stop);
    let id = at?.id;
    const giving = at && this.#giving.get(at);
    if (giving && id) await Promise.all([giving, this.#hands.stop(agent, id).catch(() => {})]);
    while (!this.#closing && this.#stopping.get(computer) === stop) {
      if (!id) {
        const now = await this.#checkHands(agent);
        if (now === undefined) await this.#rest(1000);
        else if (!now || ['done', 'failed', 'stopped'].includes(now.state)) break;
        else id = now.job;
        continue;
      }
      try { await this.#hands.stop(agent, id); break; } catch (e) {
        if (!(e instanceof HandsError) || e.why !== 'offline') this.#log('stop', e);
        const now = await this.#checkHands(agent);
        if (now !== undefined && (now?.job !== id || ['done', 'failed', 'stopped'].includes(now.state))) break;
        await this.#rest(1000);
      }
    }
    if (this.#stopping.get(computer) === stop) { this.#stopping.delete(computer); this.#go(); }
  }

  #inTurn(id: ComputerId, doing: () => Promise<Reply>): Promise<Reply> {
    const before = this.#turns.get(id), mine = before ? before.then(doing) : doing();
    const over = mine.catch(() => {});
    this.#turns.set(id, over);
    void over.then(() => { if (this.#turns.get(id) === over) this.#turns.delete(id); });
    return mine;
  }
  #turn(id: ComputerId, to: Turning['to'], doing: () => Promise<Reply>): Promise<Reply> {
    const c = this.#computer(id);
    return c?.state === 'on' ? this.#mark(c, to, () => this.#inTurn(id, doing)) : this.#inTurn(id, doing);
  }
  #mark(c: Computer, to: Turning['to'], doing: () => Promise<Reply>): Promise<Reply> {
    const was = this.#turnings.get(c.id);
    if (was?.to === to) return was.reply;
    const mine: Turning = { to, waits: null };
    c.turning = mine;
    this.#commit();
    const reply = doing().finally(() => {
      if (this.#turnings.get(c.id)?.reply === reply) this.#turnings.delete(c.id);
      if (c.turning === mine) c.turning = null;
      this.#commit();
    });
    this.#turnings.set(c.id, { to, reply });
    void this.#waitsFor(c, mine);
    return reply;
  }
  async #waitsFor(c: Computer, mine: Turning): Promise<void> {
    for (let ms = 3000; ; ms = 1000) {
      await this.#rest(ms);
      if (c.turning !== mine || this.#closing) return;
      const at = this.#job(c.task)?.attempt;
      const waits = mine.to === 'on' ? 'memory' : this.#leaving.has(c.id) || this.#stopping.has(c.id) ? 'stopping'
        : mine.to === 'ai' || mine.to === 'go' ? 'answer' : at && !at.began && !at.paused ? 'giving' : 'acting';
      if (waits !== mine.waits) { mine.waits = waits; this.#commit(); }
    }
  }
  #answered(job: Job, text: string, given: Given[] = []): Promise<Reply> {
    const { asking } = job, c = this.#at(job), answer = this.state.talk.at(-1);
    const doing = async () => {
      if (job.asking !== asking) return no('not-now');
      if (!given.length) return this.#answer(job, text);
      const names = await this.#attach(job, given);
      return names && job.asking === asking ? this.#answer(job, text, names) : no('not-now');
    };
    return (c ? this.#inTurn(c.id, doing) : doing()).then((reply) => {
      if (reply.ok && answer?.from === 'user') this.state.talk = this.state.talk.map(m => m.id === answer.id ? { ...m, answerFor: job.task.id } : m);
      return reply;
    });
  }
  async #note(c: Computer, text: string, given: Given[]): Promise<Reply> {
    const job = this.#job(c.task);
    const names = job && given.length ? await this.#attach(job, given) : [];
    if (!names || c.control !== 'you' || !c.task) return no('not-now');
    const full = text + (names.length ? this.#words.attached(names) : '');
    (this.#misc.notes[c.id] ??= []).push(full);
    if (job?.run) this.#add(job, full);
    this.#say(this.#words.held, c.task);
    return OK;
  }
  async #attach(job: Job, given: Given[]): Promise<string[] | null> {
    const c = this.#at(job), agent = job.attempt && c && this.#agents.get(c.id);
    const more: Given[] = [];
    try {
      if (job.attempt && !agent) throw new Error('offline');
      const used = new Set([...job.makes, ...job.inputs.map((i) => i.name), ...(agent ? (await this.#hands.files(agent)).map((f) => f.name) : [])].map(name => name.toLowerCase()));
      for (const g of given) {
        const one = { id: g.id, name: availableName(g.name, used) };
        if (one.name !== g.name) {
          one.id = this.#book.id('f');
          await copyFile(this.#given(g.id, g.name), join(folder(this.#data, 'given', one.id), one.name));
          this.#misc.given.push(one);
        }
        if (agent) await this.#hands.put(agent, one.name, this.#given(one.id, one.name));
        used.add(one.name.toLowerCase());
        more.push(one);
      }
    } catch (e) { this.#log('attach', e); this.#say(this.#words.notPut(given.map((g) => g.name)), job.task.id); return null; }
    job.inputs = [...job.inputs, ...more.map((g) => ({ name: g.name, user: g.id }))];
    job.task.files = this.#files(job, job.task.files[0]?.state ?? 'unfinished');
    return more.map((g) => g.name);
  }

  /** Wait for attachments before forwarding instructions. Replays reuse the recorded result. */
  async #attachHint(order: OrderLine, task: TaskId): Promise<void> {
    if (!order.files.length || order.attached?.some(a => a.task === task)) return;
    const job = this.#job(task) ?? this.#book.gone.get(task);
    if (!job || job.task.kind !== 'work' || job.task.state === 'done') return;
    const put = async () => {
      const names = await this.#attach(job, order.files);
      (order.attached ??= []).push({ task, names });
      return OK;
    };
    const c = this.#at(job);
    if (c) await this.#inTurn(c.id, put);
    else await put();
  }

  async #hold(id: ComputerId, control: 'you' | 'paused'): Promise<Reply> {
    const c = this.#computer(id);
    if (!c) return no('no-computer');
    if (c.state !== 'on' || !this.#agents.has(id) || (control === 'paused' && !c.task)) return no('not-now');
    this.#holding.set(id, Promise.withResolvers<boolean>());
    const calm = await this.#calm(c).finally(() => { this.#holding.delete(id); });
    if (!calm) {
      const job = this.#job(c.task);
      if (job?.asking?.kind === 'lost') this.#say(this.#words.cannotTake(c.name), job.task.id);
      else if (job?.attempt) void this.#onward(job, job.attempt);
      return no('not-now');
    }
    if (c.state !== 'on' || (control === 'paused' && !c.task)) return no('not-now');
    c.control = control;
    this.#turned(this.#job(c.task));
    this.#clock(c);
    return OK;
  }
  async #calm(c: Computer): Promise<boolean> {
    for (let k = 0; this.#leaving.has(c.id) || this.#stopping.has(c.id); k++) { if (k >= 200) return false; await this.#rest(100); }
    for (;;) {
      const job = this.#job(c.task), at = job?.attempt;
      if (job?.asking?.kind === 'lost') {
        const agent = this.#agents.get(c.id);
        if (!agent) return false;
        try {
          const now = await this.#checkHands(agent);
          if (now === undefined) return false;
          if (now && !['done', 'failed', 'stopped'].includes(now.state)) await this.#hands.stop(agent, now.job);
          if (this.#job(c.task) !== job || this.#agents.get(c.id)?.token !== agent.token) return false;
          return true;
        } catch (e) { this.#log('stop', e); return false; }
      }
      if (!job || !at || (job.task.state !== 'working' && job.asking?.kind !== 'hands')) return true;
      const giving = () => !at.began && !at.paused && !this.#calmNow.has(at) && this.#still(job, at);
      for (let k = 0; giving() && k < 200; k++) await this.#rest(100);
      if (giving() || !await Promise.race([this.#pause(job, at), this.#holding.get(c.id)!.promise])) return false;
      if (this.#job(c.task)?.attempt === at) return true;
      if (this.#leaving.has(c.id) || this.#stopping.has(c.id)) return this.#calm(c);
    }
  }
  async #pause(job: Job, at: Attempt): Promise<boolean> {
    const agent = this.#agents.get(at.computer);
    if (!agent || !at.began || this.#reviewing(job)) return true;
    await this.#answering.get(job.task.id);
    await this.#resuming.get(at);
    if (!this.#still(job, at) || at.paused) return true;
    try {
      if (await this.#hands.pause(agent, at.id) === 'paused') {
        at.paused = true;
        if (job.attempt === at && job.asking?.kind === 'hands') {
          this.#over(job);
          this.#busy(job);
          job.task.line = job.task.steps.find((s) => s.state === 'doing')?.text ?? '';
          if (this.state.headline?.about === job.task.id) this.state.headline = null;
        }
      }
      this.#commit();
      return true;
    } catch (e) {
      this.#log('pause', e);
      if (!(e instanceof HandsError) || e.why !== 'not-now') return false;
      const over = () => this.#reviewing(job) || !this.#still(job, at) || (job.task.state !== 'working' && job.asking?.kind !== 'hands');
      for (let k = 0; !over() && k < 20; k++) await this.#rest(100);
      return over();
    }
  }
  async #pausedNow(job: Job, at: Attempt): Promise<boolean> {
    const agent = this.#agents.get(at.computer);
    if (!agent || !at.began || this.state.trouble || this.#reviewing(job) || this.#resuming.has(at)) return false;
    const seen = await this.#checkHands(agent);
    return seen?.job === at.id && seen.state === 'paused' && this.#still(job, at);
  }
  async #release(id: ComputerId): Promise<Reply> {
    const c = this.#computer(id);
    if (!c) return no('no-computer');
    if (c.control === 'ai') return OK;
    const touched = c.control === 'you';
    if (touched) { const mine = this.#job(c.task); if (mine) { mine.touched = true; this.#rethought(mine); } }
    const job = this.#job(c.task), at = job?.attempt, agent = this.#agents.get(id);
    if (job && at && !at.paused && job.task.state === 'working' && await this.#pausedNow(job, at)) at.paused = true;
    c.control = 'ai';
    this.#turned(job);
    const note = (this.#misc.notes[id] ?? []).join('\n');
    const now = agent && job && at?.paused && job.attempt === at && !this.state.trouble && !this.#yours(job);
    if (now) {
      this.#commit();
      // Take control away from the user before the worker can resume.
      if (!await this.#resume(job, at, { touched, note })) {
        if (this.#still(job, at) && at.paused) c.control = touched ? 'you' : 'paused';
        return no('not-now');
      }
    }
    if ((touched || note) && !now && job?.attempt) job.attempt.touched = [job.attempt.touched, note].filter(Boolean).join('\n');
    delete this.#misc.notes[id];
    if (job && touched) this.#say(this.#words.handBack, job.task.id);
    this.#clock(c);
    return OK;
  }
  async #resume(job: Job, at: Attempt, how: { touched: boolean; note: string }): Promise<boolean> {
    const earlier = this.#resuming.get(at);
    if (earlier) {
      const ok = await earlier;
      if (ok && (how.touched || how.note)) at.touched = [at.touched, how.note].filter(Boolean).join('\n');
      return ok;
    }
    const agent = this.#agents.get(at.computer);
    if (!agent) return false;
    const said = at.touched === undefined && !at.hints?.length ? how : { touched: true, note: [at.touched, ...(at.hints ?? []), how.note].filter(Boolean).join('\n') };
    if (!at.began) { if (said.touched) at.touched = said.note; at.paused = false; void this.#begin(job, at); return true; }
    const doing = this.#hands.resume(agent, at.id, said).catch((e: unknown) => this.#arrived(job, at, agent, 'paused', e));
    const mine = doing.then(() => {
      at.paused = false;
      delete at.touched;
      delete at.hints;
      const r = this.#recent.get(job.task.id);
      if (r) r.at = Date.now();
      return true;
    }, (e: unknown) => { this.#log('resume', e); return false; });
    this.#resuming.set(at, mine);
    try { return await mine; } finally { this.#resuming.delete(at); }
  }
  #turned(job: Job | null | undefined): void { if (job) this.#touches.set(job, (this.#touches.get(job) ?? 0) + 1); }
  #since(job: Job): () => boolean { const was = this.#touches.get(job); return () => this.#touches.get(job) !== was; }
  #held(id: ComputerId): boolean { return this.#holding.has(id) || this.#computer(id)?.control !== 'ai'; }
  #checkHands(agent: Agent) {
    return Promise.race([this.#hands.now(agent).catch(() => undefined), this.#rest(5000).then(() => undefined)]);
  }
  /** A lost reply does not imply a failed handback or approval. Recheck before retrying. */
  async #arrived(job: Job, at: Attempt, agent: Agent, before: 'paused' | 'asking', error: unknown): Promise<void> {
    if (!(error instanceof HandsError) || error.why !== 'offline') throw error;
    const asking = job.asking;
    for (let heard = 0, missed = 0; heard < 2 && missed < 8;) {
      if (heard + missed) await this.#rest(1000);
      const now = await this.#checkHands(agent);
      if (!this.#still(job, at) || job.asking !== asking) throw error;
      if (now === undefined) { missed++; continue; }
      heard++;
      if (now?.job !== at.id) continue;
      if (now.state !== before) return;
      if (heard === 2) throw error;
    }
    const c = this.#at(job);
    if (c) this.#lost(job, c, false);
    throw error;
  }
  async #send(job: Job, at: Attempt, agent: Agent, id: string, answer: Answer): Promise<void> {
    const { touched } = at;
    if (at.hints?.length) answer = { ...answer, text: [answer.text, ...at.hints].filter(Boolean).join('\n') };
    const said = touched === undefined ? answer : { ...answer, text: answer.text === undefined ? touchedNote(touched) : `${answer.text}（${touchedNote(touched)}）` };
    const sending = this.#hands.answer(agent, at.id, id, said).catch((e: unknown) => this.#arrived(job, at, agent, 'asking', e));
    this.#answering.set(job.task.id, sending.catch(() => {}));
    try {
      await sending;
      at.paused = false; delete at.touched; delete at.hints;
      if ('allow' in said && said.allow && said.text && this.#still(job, at)) {
        await this.#hands.hint(agent, at.id, said.text).catch((e: unknown) => this.#log('hint', e));
      }
    } finally { this.#answering.delete(job.task.id); }
  }
  #reviewing(job: Job): boolean { return this.#book.chores.some((x) => (x.kind === 'review' || x.kind === 'round') && x.task === job.task.id && x.attempt === job.attempt?.id); }

  #event(computer: ComputerId, e: HandsEvent): void {
    if (this.#closing || e.seq <= (this.#misc.seen[computer] ?? 0)) return;
    this.#misc.seen[computer] = e.seq;
    const job = this.#job(this.#computer(computer)?.task ?? null);
    if (job?.attempt?.id === e.job) this.#heard(job, job.attempt, e);
    this.#commit();
    this.#go();
  }

  #heard(job: Job, at: Attempt, e: HandsEvent): void {
    const voice = this.#voice(job);
    const { task, run } = job;
    if (run?.ending) return;
    const alone = this.#alone(job), seen = gives(job).length > 0 && !run && !alone;
    const r = this.#recent.get(task.id) ?? quiet();
    this.#recent.set(task.id, r);
    at.began = true;
    switch (e.type) {
      case 'plan': {
        const done = (list: { state: string }[]) => list.filter((x) => x.state === 'done').length;
        r.plan = e.steps.map(({ text, state }) => ({ text, state: state === 'failed' ? 'doing' : state, note: null }));
        const before = done(task.steps.slice(job.past.length)), held = job.held ?? 0, plan = this.#carryOn(job, r.plan.map((x) => ({ ...x, text: stepTitle(x.text) }))), now = barred([...job.past, ...plan], job.noes).slice(job.past.length);
        r.at = Date.now();
        this.#steps(job, now);
        const doing = now.find((x) => x.state === 'doing');
        if (doing) task.line = doing.text; else if (job.noes?.some((x) => x.on)) task.line = voice.step.refused;
        const at = r.plan.find((x) => x.state === 'doing')?.text ?? '';
        if (at !== r.step && !run) Object.assign(r, { step: at, since: Date.now(), count: 0 });
        const all = done(now) + (job.held ?? 0) - held;
        if (all > before) keepLast(job.attempt);
        if (!run && all > before && done(now) < now.length) this.#glance(task.id, 'Just finished a step');
        return;
      }
      case 'action': if (seen) this.#look(job, at); r.at = Date.now(); r.actions = [...r.actions, e.text].slice(run ? -30 : -15); r.count += 1; r.all = (r.all ?? 0) + 1; if (run) { r.now = e.text; job.did = (job.did ?? 0) + 1; this.#keepUp(task); } else this.#long(task); return;
      case 'did': if (run) { job.did = Math.max(0, (job.did ?? 0) + e.more); this.#keepUp(task); } return;
      case 'shot':
        r.shot = e.name;
        if (seen) { at.shots = [...at.shots ?? [], { name: e.name }]; if (at.shots.length > 60) at.shots.splice(at.shots.findIndex((x) => !x.kept), 1); }
        return;
      case 'trouble': if (e.count >= 2) this.#glance(task.id, `Consecutive failures on this step: ${e.count}`); return;
      case 'submitted': if (run) return; job.submitted = e.what; if (seen || alone) job.sends = [...job.sends ?? [], { trip: at.id, what: e.what, at: e.at }].slice(-60); if (seen) { keepLast(at); this.#catch(job, at); } return;
      case 'state': break;
    }
    switch (e.state) {
      case 'asking':
        if (e.question.kind === 'ask') e.question.text = noFolder(e.question.text, voice.folder);
        if (e.question.kind === 'approve') this.#ask(job, { kind: 'hands', question: e.question }, { kind: 'ask', text: e.question.text, ...(e.question.command ? { command: e.question.command } : {}), options: this.#words.allow });
        else if (alone || e.question.danger || dangerous(e.question.text)) this.#ask(job, { kind: 'hands', question: e.question }, { kind: 'ask', text: e.question.text, options: [] });
        else { task.line = voice.lines.asking; this.#book.chores.push({ id: this.#book.id('c'), kind: 'reply', task: task.id, attempt: at.id, question: e.question }); }
        return;
      case 'needs-token': { const agent = this.#agents.get(at.computer); if (agent) void this.#renew(job, at, agent, e).catch((x: unknown) => this.#log('renew', x)); return; }
      case 'done':
        this.#steps(job, unmarked(task.steps.slice(job.past.length)).map((x) => job.noes?.length ? (x.state === 'doing' ? { ...x, state: 'todo' } : x) : { ...x, state: 'done' }));
        task.line = alone ? (this.#endless(job) ? voice.lines.again : voice.lines.saving) : run ? voice.lines.round : voice.lines.reviewing;
        if (at.allow === 0 && job.kept !== undefined) { job.said = job.kept; job.opened = e.summary; } else job.said = e.summary;
        this.#book.chores.push({ id: this.#book.id('c'), kind: run && !(alone && !this.#endless(job)) ? 'round' : 'review', task: task.id, attempt: at.id });
        return;
      case 'failed': this.#failed(job, e.why, e.detail); return;
      case 'stopped': if (task.state === 'working') this.#stuck(job, this.#withNo(job, voice.failed.stuck)); return;
      default: return;
    }
  }

  #failed(job: Job, why: 'budget' | 'model' | 'stuck' | 'unknown', detail: string): void {
    const used = this.#relay.used(job.task.id);
    const allow = this.#allowed(job);
    job.reasons = [...(allow === 0 ? job.reasons : []), 'Previous attempt incomplete. Check progress before resuming.'];
    if (why === 'budget' && used.over !== 'total' && job.run) { if (job.attempt) this.#ended.add(job.attempt); this.#fullUp(job); return; }
    if (why === 'budget' && used.over !== 'total') {
      this.#ask(job, { kind: 'limit' }, { kind: 'limit', text: this.#sofar(job, used.usd), options: [] });
      return;
    }
    const c = this.#at(job);
    if (why === 'model' && this.state.trouble?.kind === 'model') {
      this.#stuck(job, this.#text.trouble.retiredTask);
      return;
    }
    if (why === 'model' && c && this.state.trouble) { job.attempt = this.#attempt(job, c, { keeps: true, paused: true, touched: undefined, allow }); return; }
    const own = noCodes(detail).trim();
    this.#log('failed', `${why} ${/^[\w.:]+$/.test(own) ? own : ''}`);
    this.#stuck(job, (this.#language(job) === 'en' ? /[a-z]{2,} [a-z]/i.test(own) : zh.han.test(own)) && !zh.internalCode.test(own) ? fromStart(own, this.#language(job)) : this.#withNo(job, this.#voice(job).failed[why]));
  }
  #sofar(job: Job, usd: number): string {
    if (job.task.byCalls || this.#relay.used(job.task.id).unpriced) return this.#callLimit(job);
    const c = this.#at(job), steps = job.task.steps.slice(job.past.length - (job.held ?? 0)), k = steps.findIndex((s) => s.state === 'doing');
    if (c) this.#clock(c);
    return this.#voice(job).limit(Math.max(1, Math.round((c?.clock?.spent ?? 0) / 60_000)), usd, k < 0 ? null : { n: k + 1, all: steps.length, text: (steps[k] as Step).text });
  }
  #stuck(job: Job, text: string, kind: 'failed' | 'lost' | 'limit' = 'failed'): void {
    const voice = this.#voice(job);
    if (job.run && kind === 'failed') { if (job.run.fails < STEADY_FAILS && this.#carry(job, text)) return; text = voice.steadyFails(text); }
    else if (deed(job)) text = voice.deedAgain(text);
    const warning = job.submitted ? voice.submitted(job.submitted) : '';
    this.#ask(job, { kind }, { kind: warning ? 'again' : 'failed', text: [text, warning].filter(Boolean).join(this.#language(job) === 'en' ? ' ' : ''), options: [] });
    const at = job.attempt, agent = at?.began && kind === 'failed' ? this.#agents.get(at.computer) : undefined;
    if (agent) void this.#leaves(job, agent).catch((e: unknown) => this.#log('left', e));
  }

  #ask(job: Job, asking: Asking, question: Question): void {
    const voice = this.#voice(job);
    const { task } = job;
    this.#over(job);
    job.asking = { ...asking, language: this.state.settings.language };
    task.state = 'asking';
    task.question = question;
    task.files = task.files.map((f) => f.state === 'writing' || f.state === 'fixing' ? { ...f, state: 'unfinished' } : f);
    task.steps = marked(unbarred(task.steps, job.noes, true), question.text, voice.step.yours);
    const c = this.#at(job);
    if (c) this.#clock(c);
    const lead = voice.question(task.title);
    this.#talk('boss', lead + question.text, { asks: task.id, skip: lead.length });
    this.state.headline = { text: lead.trimEnd(), about: task.id };
  }
  #busy(job: Job): void {
    job.task.state = 'working';
    const now = job.attempt?.keeps ? 'fixing' : 'writing';
    job.task.files = job.task.files.map((f) => f.state === 'unfinished' ? { ...f, state: now } : f);
  }
  #over(job: Job): void {
    job.asking = null;
    job.task.question = null;
    job.task.steps = barred(unmarked(job.task.steps), job.noes);
    if (job.noes?.some((x) => x.on)) job.task.line = this.#voice(job).step.refused;
    if (this.state.talk.some((m) => m.asks === job.task.id)) this.state.talk = this.state.talk.map((m) => m.asks === job.task.id ? { ...m, asks: null } : m);
  }

  async #answer(job: Job, text: string, names: string[] = []): Promise<Reply> {
    const tail = names.length ? this.#words.attached(names) : '', full = text + tail;
    const { asking, task } = job;
    const at = job.attempt, c = this.#at(job), agent = c && this.#agents.get(c.id);
    if (!asking) return no('not-now');
    if (job.run && job.tries > 0 && stopRequested(text.trim())) { this.#cancel(job); return OK; }
    const buttons = words(asking.language ?? 'zh');
    const working = () => { this.#over(job); this.#busy(job); this.#toEnd(task); if (c) this.#clock(c); };
    if (asking.kind === 'hands') {
      if (!agent || !at) return no('not-now');
      const was = c.control;
      if (was === 'you') { job.touched = true; at.touched = [at.touched, ...(this.#misc.notes[c.id] ?? [])].filter(Boolean).join('\n'); delete this.#misc.notes[c.id]; }
      c.control = 'ai';
      if (was !== 'ai') this.#turned(job);
      const { id, kind, danger } = asking.question;
      const [yes, not] = buttons.allow;
      const previous = job.submitted;
      if (kind === 'approve' && text === yes && (danger === 'pay' || danger === 'send' || danger === 'again')) job.submitted = asking.question.text;
      const noes = job.noes;
      this.#refuse(job, asking.question, text, !!tail, was === 'you');
      this.#commit();
      try {
        if (kind === 'approve') {
          const own = text !== yes && text !== not;
          await this.#send(job, at, agent, id, { allow: text === yes, ...(own || tail ? { text: own ? full : tail } : {}) });
          if (own || tail) this.#add(job, full);
        } else { this.#add(job, `${asking.question.text} User answered: ${full}`); await this.#send(job, at, agent, id, { text: full }); }
      } catch (e) {
        this.#log('answer', e);
        if (job.asking === asking && c.control === 'ai') { c.control = was; job.submitted = previous; job.noes = noes; task.steps = barred(task.steps, noes); }
        return no('not-now');
      }
      if (job.asking === asking && job.attempt === at) working();
      if (this.#job(task.id)?.task.finishedAt == null) this.#say(this.#words.answered, task.id, { folded: [task.id] });
      return OK;
    }
    if (asking.kind === 'computer') {
      const target = this.state.computers.find((other) => other.name === text);
      if (!target) return no('not-now');
      this.#over(job);
      job.pin = task.computer = target.id;
      task.state = 'queued';
      this.#say(this.#words.answered, task.id, { folded: [task.id] });
      this.#wake();
      return OK;
    }
    if (asking.kind === 'gone') {
      if (text === buttons.gone[1]) { this.#cancel(job); return OK; }
      const files = job.inputs.length;
      job.inputs = job.inputs.filter((i) => !('task' in i) || this.#book.jobs.has(i.task));
      const alone = !!job.follows && !this.#book.jobs.has(job.follows);
      if (alone) job.follows = undefined;
      this.#add(job, (text === buttons.gone[0] ? files !== job.inputs.length ? 'The original input file is gone. Use the available files.' : alone ? 'The previous task was canceled. Prepare any pages or settings you need from scratch.' : 'The earlier answer is unavailable. Look up any information you need.' : text) + tail);
      this.#over(job);
      task.state = 'queued';
      task.files = this.#files(job, 'unfinished');
      if (job.first) { this.#askFirst(job); return OK; }
      this.#say(this.#words.answered, task.id, { folded: [task.id] });
      return OK;
    }
    if (asking.kind === 'first') {
      this.#add(job, `${job.first} User answered: ${full}`);
      this.#told(job);
      this.#say(this.#words.answered, task.id, { folded: [task.id] });
      this.#wake();
      return OK;
    }
    if (asking.kind === 'watch') {
      if (text === buttons.goOn[1]) { this.#cancel(job); return OK; }
      if (job.run && !at) {
        if (text !== buttons.goOn[0] || tail) this.#add(job, full);
        job.hints = [];
        this.#over(job);
        this.#requeue(job, null);
        this.#say(this.#words.answered, task.id, { folded: [task.id] });
        this.#wake();
        return OK;
      }
      if (job.run && this.#broke(job)) {
        if (text !== buttons.goOn[0] || tail) this.#add(job, full);
        job.reasons = job.hints.slice(-1);
        job.hints = [];
        this.#over(job);
        this.#askLimit(job);
        return OK;
      }
      if (!agent || !at) return no('not-now');
      if (job.run && c && !at.paused) { if (text !== buttons.goOn[0] || tail) this.#add(job, full); job.reasons = job.hints.slice(-1); job.hints = []; this.#over(job); if (c.control === 'paused') c.control = 'ai'; this.#again(job, c, true); this.#say(this.#words.answered, task.id, { folded: [task.id] }); return OK; }
      if (text !== buttons.goOn[0] || tail) { this.#add(job, full); await this.#hands.hint(agent, at.id, full).catch((e: unknown) => this.#log('hint', e)); }
      job.hints = [];
      job.busy = [];
      // Save the reply until the user hands back control or the computer reconnects.
      const paused = at.paused || (!this.#held(at.computer) && await this.#pausedNow(job, at));
      if (job.asking !== asking || !this.#still(job, at)) return no('not-now');
      if (paused && !this.#held(at.computer) && !this.state.trouble && !await this.#resume(job, at, { touched: false, note: '' })) return no('not-now');
      working();
      this.#say(this.#words.answered, task.id, { folded: [task.id] });
      return OK;
    }
    if (asking.kind === 'accept') {
      if (text === buttons.accept[2]) { this.#cancel(job); return OK; }
      if (text === buttons.accept[0] && !this.#handed(job)) { this.#say(this.#words.nothingToTake(task.title), task.id); return OK; }
      if (text === buttons.accept[0]) { try { this.#finish(job, asking.twice ? this.#voice(job).twiceShort : this.#voice(job).acceptedShort(asking.unchecked), { what: this.#voice(job).acceptedUnsure, rules: task.rules.map((_, i) => i) }, asking.twice ? 'twice' : asking.unchecked ? 'unchecked' : 'failed'); } catch (e) { this.#log('finish', e); return no('no-room'); } this.#over(job); return OK; }
      if (c && c.state !== 'on') return no('not-now');
      if (text !== buttons.accept[1] || tail) this.#add(job, full);
      if (!c) {
        if (job.reasons.length) job.text += `\n\nPrevious submission failed review: ${job.reasons.join('；')}`;
        this.#over(job);
        this.#requeue(job, null);
        this.#say(this.#words.answered, task.id, { folded: [task.id] });
        this.#wake();
        return OK;
      }
      if (text !== buttons.accept[1] || tail) job.reasons = [...job.reasons, full];
      job.back = 0;
      this.#over(job);
      if (c.control === 'paused') c.control = 'ai';
      this.#again(job, c, true);
      this.#say(this.#words.answered, task.id, { folded: [task.id] });
      return OK;
    }
    return no('not-now');
  }
  #refuse(job: Job, asked: HandsQuestion, text: string, more: boolean, touched: boolean): void {
    if (job.run) return;
    const now = { ...askedAt(job.task.steps), about: asked.text, pay: asked.danger === 'pay' || zh.payment.test(asked.text) }, no = !more && (plainNo(text) || text === words(job.asking?.language ?? 'zh').allow[1]);
    if (touched) this.#rethought(job);
    // Declining an optional change is an answer. Only permission requests count as refusals.
    if (no && asked.kind !== 'approve' && !refuses(text, asked.text)) { job.brushed = true; return; }
    const was = job.noes ?? [], rest = was.filter((x) => !about(x, now));
    job.task.steps = unbarred(job.task.steps, was.filter((x) => !rest.includes(x)));
    job.noes = no ? [...rest, { ...now, on: true, language: this.state.settings.language }] : rest.length ? rest : undefined;
  }
  #rethought(job: Job): void { job.brushed = undefined; if (!job.noes) return; job.task.steps = unbarred(job.task.steps, job.noes); job.noes = undefined; }
  #leftOut(job: Job): string | null { return job.noes?.length ? toldOf(forUser(job.said ?? '', this.#voice(job).folder)) || this.#voice(job).leftOut : null; }
  #markOmission(job: Job): void {
    const result = job.task.result;
    if (!result || !job.noes?.length) return;
    result.omitted ??= this.#leftOut(job) ?? this.#voice(job).leftOut;
    if (result.answer && toldOf(result.answer) === result.omitted) result.omittedInAnswer = true;
  }
  #notDone(job: Job, most: number): string | null {
    const voice = this.#voice(job);
    if (!job.noes?.length) return null;
    const told = toldParts(forUser(job.said ?? '', voice.folder).trim()).slice(0, most), left = this.#skipped(job);
    return [...(told.length ? told : [voice.leftOut]), ...(left.length ? [voice.missed(left)] : [])].join(this.#language(job) === 'en' ? ' ' : '');
  }
  #skipped(job: Job): string[] {
    const plan = this.#recent.get(job.task.id)?.plan ?? [];
    return job.noes?.length ? missed(job.task.steps.filter((s) => s.state === 'todo' && !refused(s) && !OURS.includes(s.text)).map(({ text }) => ({ text, full: plan.find((p) => stepTitle(p.text) === text)?.text ?? text })), job.noes, job.makes) : [];
  }
  #withNo(job: Job, text: string): string { return job.noes?.length ? [this.#voice(job).leftOut, text].join(this.#language(job) === 'en' ? ' ' : '') : text; }
  #askFirst(job: Job): void { if (job.first) this.#ask(job, { kind: 'first' }, { kind: 'ask', text: job.first, options: [] }); }
  #told(job: Job): void {
    job.first = undefined;
    this.#over(job);
    job.task.state = 'queued';
  }
  #add(job: Job, text: string): void { job.text += `\n\nUser added: ${text}`; }
  // Mark amendments so the guest checks names against the latest request.
  #amend(job: Job, text: string): void {
    const title = correctedTitle(job.task.title, job.text, [text]);
    if (title !== job.task.title) job.task.title = job.short = title;
    if (!job.plain) { this.#add(job, text); return; }
    const n = 2 + (job.text.match(zh.updateMarker)?.length ?? 0);
    if (job.notes) job.notes = job.notes.map((x) => x.replace(zh.excerpt, 'The opening excerpt comes from this user message:'));
    this.#add(job, zh.messageCount.test(text) ? text : `${text}\n(The user gave ${n} messages. Later corrections take precedence. Include added requirements.)`);
  }

  #stopPlanning(task?: TaskId): void {
    const active = this.#listening;
    if (!active) return;
    const lines = [active.chore, ...active.chore.extra ?? []];
    const stop = lines.filter((x) => !task || x.about === task || x.journal?.rounds.flat().some((c) => c.result?.task === task || c.args.task === task));
    if (!stop.length) return;
    for (const x of stop) if (x.journal) x.journal.finished = true;
    this.#interrupted.add(active.chore);
    this.#listening = undefined;
    active.abort();
    if (!task) {
      const sent = stop.some((line) => line.journal?.rounds.some((batch) => batch.some(({ result }) => {
        const job = result?.task && this.#job(result.task);
        return job && job.task.state !== 'done';
      })));
      const said = this.#words.stoppedPlanning(sent);
      this.#say(said);
      this.#hear('boss', said);
    }
  }

  async #chore(chore: Chore): Promise<void> {
    if (this.#running.has(chore.id) || (chore.kind === 'plan' && this.#book.chores.some((x) => x.kind === 'plan' && this.#running.has(x.id)))) return;
    // Answering could resume work while the user has control. Reviewing could read an unfinished edit.
    if (chore.kind !== 'plan') { const c = this.#job(chore.task)?.attempt?.computer; if (c && this.#held(c)) return; }
    const mine = chore.kind === 'plan' ? null : this.#job(chore.task), alone = this.#alone(mine);
    if (alone && chore.kind === 'reply') { this.#book.chores = this.#book.chores.filter((x) => x !== chore); if (mine?.attempt?.id === chore.attempt) this.#ask(mine, { kind: 'hands', question: chore.question }, { kind: 'ask', text: chore.question.text, options: [] }); this.#commit(); return; }
    if (!alone && !this.#keyed()) { this.#noKey(); return; }
    const tried = this.#tries.get(chore.id) ?? { k: 0, since: 0 }, since = tried.since || Date.now();
    const { n, calls, usd } = chore.retry ?? { n: 0, ...BOSS_LIMIT };
    const holder = `boss/${chore.id}${n ? `~${n}` : ''}`;
    this.#running.set(chore.id, holder);
    const here = () => !this.#closing && this.#book.chores.includes(chore);
    try {
      const language = chore.kind === 'plan' ? this.#requestLanguage(chore) : mine ? this.#language(mine) : this.state.settings.language;
      const boss = this.#boss(holder, language, { calls, usd });
      if (chore.kind === 'plan') await this.#plan(chore, boss, here);
      else {
        const job = this.#job(chore.task), at = job?.attempt;
        if (job && at?.id === chore.attempt) { if (!await (alone ? (chore.kind === 'round' ? this.#next(job, at, here) : this.#collect(job, at, here)) : chore.kind === 'review' ? this.#review(job, at, boss, here) : chore.kind === 'round' ? this.#round(job, at, boss, here) : this.#reply(job, at, chore.question, boss, here))) return; }
      }
      this.#tries.delete(chore.id);
      if (here()) this.#book.chores = this.#book.chores.filter((x) => x !== chore);
    } catch (e) {
      if (!here() || this.#interrupted.delete(chore)) { this.#tries.delete(chore.id); return; }
      this.#log(`boss ${chore.kind}`, e);
      // Honor a possible stop request before retrying the failed call.
      if (chore.kind === 'plan') {
        const lines = [chore, ...chore.extra ?? []], ours = new Set(lines.flatMap((x) => callsOf(x).flatMap((c) => c.result?.task ?? [])));
        for (const x of lines) {
          if (x.journal?.finished || !mayWantToStop(x.text) || callsOf(x).some((c) => c.name === 'change' && c.args.do === 'cancel' && c.result?.did)) continue;
          const stops = this.#meant(x.about, x.to, ours);
          if (!stops) continue;
          (x.journal ??= { rounds: [] }).finished = true;
          this.#cancel(stops);
          this.#say(this.#words.stoppedAnyway(stops.task.title, didOf(x)), stops.task.id);
        }
        if (lines.every((x) => x.journal?.finished)) { this.#tries.delete(chore.id); this.#book.chores = this.#book.chores.filter((x) => x !== chore); return; }
      }
      let error = e instanceof BossError ? e : null;
      let again = error?.why === 'unreachable' || e instanceof HandsError && e.why === 'offline';
      if (again) {
        const used = this.#relay.used(holder);
        const leftCalls = calls - (used.calls - (used.estimated?.calls ?? 0) - (used.refused ?? 0));
        const leftUsd = Number((usd - (used.usd - (used.estimated?.usd ?? 0))).toFixed(12));
        if (leftCalls <= 0 || leftUsd <= 0) { again = false; error = new BossError('limit'); }
        else chore.retry = { n: n + 1, calls: leftCalls, usd: leftUsd };
      }
      const left = since + PATIENT / this.#pace - Date.now();
      if (again && this.state.trouble) { this.#tries.delete(chore.id); await this.#rest(3000); }
      else if (again && left > 0) { this.#tries.set(chore.id, { k: tried.k + 1, since }); await this.#rest(Math.min(3000 * 2 ** tried.k, 60_000, left * this.#pace)); }
      else { this.#tries.delete(chore.id); this.#book.chores = this.#book.chores.filter((x) => x !== chore); this.#gaveUp(chore, error); }
    } finally {
      this.#running.delete(chore.id);
      const paid = chore.kind === 'round' ? this.#job(chore.task)?.run : undefined;
      if (paid) { const now = this.#relay.used(holder), had = this.#counted.get(holder) ?? { calls: 0, usd: 0 }; paid.watched += now.usd - had.usd; paid.asked = (paid.asked ?? 0) + now.calls - had.calls; this.#counted.set(holder, { calls: now.calls, usd: now.usd }); }
      if (!this.#closing) { this.#relay.revoke(holder); this.#commit(); this.#go(); }
    }
  }
  #meant(about: TaskId | null, to: ComputerId | null, except?: Set<string>): Job | null {
    const doing = this.state.tasks.filter((t) => (t.state === 'working' || t.state === 'asking') && !except?.has(t.id));
    const job = this.#job(about) ?? this.#job(this.#computer(to)?.task ?? null) ?? (!about && !to && doing.length === 1 ? this.#job(doing[0]?.id ?? null) : null);
    return job?.run && !job.run.ending && job.tries > 0 && (job.task.state === 'working' || job.task.state === 'asking') ? job : null;
  }
  #gaveUp(chore: Chore, e: BossError | null): void {
    const why = e?.why ?? 'confused', status = e?.status ?? 0;
    if (chore.kind === 'plan') {
      const voice = words(this.#requestLanguage(chore));
      const lines = [chore, ...chore.extra ?? []], open = lines.filter((x) => !x.journal?.finished), did = [...new Set(open.flatMap(didOf))], left = open.filter((x) => !didOf(x).length);
      if (did.length || lines.length > 1) {
        const said = voice.bossHalf(why, status, did, left.map(line => {
          const text = line.text.trim().replace(/\s+/g, ' ');
          return this.#requestLanguage(line) === 'en' ? excerpt(text, 60, '…') : excerpt(text, 24, '……');
        }), left.length < open.length);
        this.#say(said);
        this.#hear('boss', said);
        return;
      }
      this.#say(why === 'limit' ? voice.bossLimit : why === 'refused' ? voice.bossRefused(status) : why === 'full' ? voice.bossFull : why === 'unreachable' ? voice.bossDown : voice.confused);
      return;
    }
    const job = this.#job(chore.task);
    if (!job || job.attempt?.id !== chore.attempt) return;
    if (this.#alone(job)) {
      if (chore.kind === 'round') { if (job.task.state === 'working') this.#onwards(job, null); return; }
      const name = this.#at(job)?.name ?? '';
      this.#done(job, job.attempt, []);
      this.#say(this.#voice(job).notFetched(job.task.title, name, this.#leftOut(job)), job.task.id, job.noes?.length ? { text: this.#voice(job).notFetched(job.task.title, name, '') } : {});
      return;
    }
    if (chore.kind === 'round') {
      if (job.task.state !== 'working') return;
      if (this.#blinded(job, why === 'limit')) this.#askBlind(job); else this.#onwards(job, null);
    }
    else if (chore.kind === 'review') this.#askAccept(job, null, { unchecked: true, why: this.#voice(job).uncheckedWhy(why, status) });
    else this.#ask(job, { kind: 'hands', question: chore.question }, { kind: 'ask', text: chore.question.text, options: [] });
  }
  #askAccept(job: Job, text: string | null, { more = [], why = '', unchecked = false, twice = false }: { more?: string[]; why?: string; unchecked?: boolean; twice?: boolean } = {}): void {
    const voice = this.#voice(job);
    const some = this.#handed(job);
    this.#ask(job, { kind: 'accept', unchecked, ...(twice ? { twice } : {}) }, { kind: 'ask', text: text ?? (some ? (job.makes.length ? voice.cannotCheck : voice.cannotCheckDeed)(job.task.title, why) : voice.nothingYet(job.task.title)), options: more.length ? [...this.#words.accept.slice(some ? 0 : 1, 1), ...more] : this.#words.accept.slice(some ? 0 : 1) });
  }
  #handed(job: Job): boolean { const last = job.attempt?.id ?? job.handed; if (!job.makes.length) return !!last && job.said !== undefined; return !!last && job.makes.some((m) => existsSync(join(this.#data, 'tasks', job.task.id, last, m))); }
  #boss(holder: string, language: Settings['language'], limit = BOSS_LIMIT): Boss {
    const { boss: model } = this.state.models;
    return new Boss({ url: `http://127.0.0.1:${this.#misc.relay}/v1`, model, token: this.#relay.issue({ holder, model, ...limit }), pace: this.#pace }, language);
  }

  #planAsk(chore: OrderLine): PlanAsk {
    const { state } = this;
    const now = new Set(chore.files.map((f) => f.id));
    const names = new Set(chore.files.map((f) => f.name));
    const old = this.#misc.given.toReversed().filter((g) => !now.has(g.id) && !names.has(g.name) && names.add(g.name)).slice(0, 20);
    const room = MOST - state.computers.length;
    const did = computerState;
    return {
      text: chore.text, about: chore.about && (this.#job(chore.about) || !this.#supervise && this.#book.gone.has(chore.about)) ? chore.about : null, to: this.#computer(chore.to)?.name ?? null,
      files: [...chore.files.map((f) => ({ ...f, now: true })), ...old.map((f) => ({ ...f, now: false }))],
      before: chore.before ?? this.#misc.heard.slice(0, -1).slice(-12),
      computers: state.computers.map((c) => ({ name: c.name, state: c.control === 'you' ? controlled : did[c.state], doing: this.#job(c.task)?.task.title ?? null })),
      room: { computers: room, memory: Math.max(0, Math.floor((this.#free ?? 0) - this.#promised())) },
      tasks: this.#shown(chore.about).map((t) => ({ id: t.id, title: t.title, state: this.#job(t.id)?.asking?.kind === 'first' ? `Waiting for an answer before starting: ${this.#job(t.id)?.first}` : STATE[t.state], refused: !!this.#job(t.id)?.noes?.length, yours: this.#onlyYou(t.id), computer: this.#computer((t.state === 'done' ? this.#job(t.id)?.where : null) ?? t.computer)?.name ?? null, makes: this.#job(t.id)?.makes ?? [], takes: takes(this.#job(t.id)), follows: this.#job(t.id)?.follows ?? null, until: t.steady?.until ?? null })).concat(this.#supervise ? [] : [...this.#book.gone.values()].map(({ task: t, makes }) => ({ id: t.id, title: t.title, state: STATE.cancelled, refused: false, yours: false, computer: null, makes, takes: [], follows: null, until: t.steady?.until ?? null }))),
    };
  }
  #shown(about: TaskId | null): Task[] {
    const tasks = this.state.tasks.filter(t => t.kind === 'work'), line = new Set<string>();
    const all = tasks.map((t) => ({ id: t.id, makes: this.#job(t.id)?.makes ?? [], takes: takes(this.#job(t.id)), follows: this.#job(t.id)?.follows ?? '' })).sort((a, b) => age(a.id) - age(b.id));
    if (about) { line.add(about); for (const t of all) if (line.has(t.follows) || t.takes.some((f) => line.has(f.from) && t.makes.includes(f.name))) line.add(t.id); }
    return tasks.filter((t, k) => k >= tasks.length - 40 || t.state !== 'done' || line.has(t.id));
  }

  #did(how: Plan['changes'][number]['do'], task: Task, was: Task['state'] | undefined): string | undefined {
    const job = this.#job(task.id), { did } = this.#words;
    if (how === 'cancel') return !was || was === 'done' ? undefined : !job ? did.cancelled(task.title) : job.run?.ending ? did.stopping(task.title) : undefined;
    if (!job || task.state === 'done') return undefined;
    if (how === 'hint') return task.state === 'asking' ? undefined : did.hinted(task.title);
    if (how === 'retry') return was === 'asking' && task.state !== 'asking' ? did.changed(task.title) : undefined;
    if (how === 'budget' || how === 'until') return task.steady ? did.changed(task.title) : undefined;
    return was === 'queued' ? did.changed(task.title) : undefined;
  }
  /** Save interruptions as they arrive so recovery only repeats unfinished work. */
  #port(order: OrderLine, chore: OrderLine & { extra?: OrderLine[] }, here: () => boolean): DispatchPort {
    order.before ??= this.#misc.heard.slice(0, -1).slice(-12);
    const journal = order.journal ??= { rounds: [] };
    return {
      journal, language: this.#requestLanguage(order), read: () => this.#planAsk(order),
      later: () => { const lines = [chore, ...chore.extra ?? []]; return lines.slice(lines.indexOf(order) + 1).map((x) => x.text); },
      prepare: async ({ name, args }, signal) => {
        if (order.files.length && name === 'change' && args.do === 'hint' && typeof args.task === 'string' && here()) await this.#attachHint(order, args.task);
        if (name === 'create') await this.#fresh(Number(args.count) * Number(args.memory ?? 3));
        if (name === 'power' && args.do === 'start') await this.#fresh(this.state.computers.find((c) => c.name === args.computer)?.spec.memory);
        signal.throwIfAborted();
        if (!here()) throw new BossError('confused');
      },
      apply: (plan, together) => {
        if (order.attached?.some(a => !a.names && (plan.say || plan.changes.some(c => c.do === 'hint' && c.task === a.task)))) {
          return { text: 'Could not deliver attachments or pass on the update. The app has informed the user.', terminate: true };
        }
        const old = this.state.computers.length, first = this.state.tasks.length, was = plan.changes[0] && this.#job(plan.changes[0].task)?.task.state;
        const wasOn = plan.power[0] && this.state.computers.some((c) => c.name === plan.power[0]?.computer && c.state === 'on');
        this.#arranging = true;
        try { this.#arrange(plan, order, together); } finally { this.#arranging = false; }
        const t = plan.tasks.length ? this.state.tasks[first] : undefined;
        const receipt = (task: Task) => JSON.stringify({ id: task.id, name: task.title, state: reported(STATE[task.state], !!this.#job(task.id)?.noes?.length) });
        if (t) return { task: t.id, text: receipt(t), did: this.#words.did.sent(t.title) };
        if (plan.computers.length) { const names = this.state.computers.slice(old).map((c) => c.name); return { text: JSON.stringify({ created: names }), ...(names.length ? { created: names, did: this.#words.did.created(names) } : {}) }; }
        const change = plan.changes[0], power = plan.power[0];
        if (change) {
          const task = this.#job(change.task)?.task ?? this.#book.gone.get(change.task)?.task;
          const did = task && this.#did(change.do, task, was);
          if (task) return { text: receipt(task), ...(did ? { did } : {}) };
        }
        if (power) {
          const pc = this.#planAsk(order).computers.find((c) => c.name === power.computer);
          const now = this.state.computers.find((c) => c.name === power.computer), on = now?.state === 'on' || now?.state === 'starting';
          return { text: JSON.stringify(pc ?? {}), ...(now && (power.do === 'start' ? on : wasOn && (!on || this.#leaving.has(now.id))) ? { did: power.do === 'start' ? this.#words.did.opened(now.name) : this.#words.did.closed(now.name) } : {}) };
        }
        return { text: 'Replied.' };
      },
      save: () => { if (here()) { this.#commit(); this.#go(); } },
    };
  }

  async #plan(chore: Chore & { kind: 'plan' }, boss: Boss, here: () => boolean): Promise<void> {
    if (!this.#supervise || chore.journal) {
      const [first, ...rest] = [chore, ...chore.extra ?? []].filter((x) => !x.journal?.finished);
      if (!first) return;
      try {
        await boss.dispatch(this.#planAsk(first), this.#port(first, chore, here), (control) => {
          this.#listening = { chore, abort: control.abort, steer: (line) => {
            (chore.extra ??= []).push(line);
            control.steer(this.#port(line, chore, here));
          } };
          for (const order of rest) control.steer(this.#port(order, chore, here));
        });
      } finally { if (this.#listening?.chore === chore) this.#listening = undefined; }
      return;
    }
    for (let round = 0; round < 2; round++) {
      await this.#fresh();
      const plan = await boss.plan(this.#planAsk(chore));
      if (!here()) return;
      const starts = plan.power.filter((x) => x.do === 'start').map((x) => this.state.computers.find((c) => c.name === x.computer)?.spec.memory ?? 0);
      await this.#fresh([...starts, ...plan.computers.map((c) => c.count * c.memory)].reduce((a, b) => a + b, 0));
      if (!here()) return;
      if (checkPlan(this.#planAsk(chore), plan, false, this.#requestLanguage(chore))) continue;
      for (const c of plan.changes) if (c.do === 'hint' && chore.files.length) await this.#attachHint(chore, c.task);
      if (!here()) return;
      this.#book.chores = this.#book.chores.filter((x) => x !== chore);
      this.#arrange(plan, chore);
      return;
    }
    throw new BossError('confused');
  }

  #arrange(plan: Plan, chore: OrderLine, together: string[] = []): void {
    const { state } = this, q = this.#planAsk(chore);
    const language = this.#requestLanguage(chore), voice = words(language);
    const born = new Map<string, ComputerId>();
    for (const { name: asked, count, cores, memory, disk } of plan.computers) {
      const name = asked.trim() || this.#text.create.office(highest(state.computers.map((c) => c.name)) + 1);
      for (const [k, c] of this.#create(name, null, count, { ...OFFICE, cores, memory, disk }).entries()) {
        born.set(countUp(name, k), c.id);
        (chore.created ??= []).push({ id: c.id, name: c.name });
      }
    }
    const at = (name: string) => state.computers.find((c) => c.name === name)?.id ?? null;
    const ids = new Map(plan.tasks.map((t) => [t.key, this.#book.id('t')]));
    const real = (key: string) => ids.get(key) ?? key;
    for (const t of plan.tasks) {
      const inputs = t.files.map((f) => f.from === 'user' ? { name: f.name, user: q.files.find((x) => x.name === f.name)?.id as FileId } : { name: f.name, task: real(f.from) });
      const answers = (id: string) => (plan.tasks.find((x) => ids.get(x.key) === id)?.gives ?? this.#job(id)?.task.leaves ?? []).includes('answer');
      const follows = t.follows ? real(t.follows) : undefined, learns = [...new Set([...t.after.map(real), ...(follows ? [follows] : [])])].filter(answers), until = t.until?.trim() ?? '', gave: Gives[] = until ? ['deed'] : [...new Set(t.gives ?? [])];
      const plain = !this.#supervise, from = plain ? [...new Set([...(follows ? [follows] : []), ...t.after.map(real)])] : [];
      if (plain) for (const id of from) inputs.push(...this.#passes(id, inputs));
      const after = [...new Set([...t.after.map(real), ...(follows ? [follows] : []), ...inputs.flatMap((i) => 'task' in i ? [i.task] : [])])].filter((id) => this.#job(id)?.task.state !== 'done');
      const job = newJob(ids.get(t.key) as TaskId, {
        title: t.title.trim(), short: t.short.trim() || t.title.trim(), brief: t.brief.trim(), text: this.#supervise ? noProgram(t.text.trim()) : t.text.trim(), rules: t.rules.map(noProgram), makes: t.makes,
        inputs, after, pin: born.get(t.computer) ?? at(t.computer) ?? (follows ? this.#left(follows) : chore.to), files: [], first: t.ask.trim() || undefined,
        follows, learns: plain ? from : learns, ...(plain ? { plain, notes: t.notes ?? [] } : {}), until: until || undefined, ...(until && t.budget ? { usd: t.budget } : {}), leaves: [...(t.makes.length ? ['file' as const] : []), ...gave],
      });
      job.task.language = language;
      this.#checkPrice(job);
      if (chore.created?.length) job.created = [...chore.created];
      if (plan.tasks.length === 1 && !plan.changes.length && !plan.computers.length && !plan.power.length && !job.text.includes(chore.text)) job.original = chore.text;
      this.#book.jobs.set(job.task.id, job);
      state.tasks = [...state.tasks, job.task];
      job.task.files = this.#files(job, 'unfinished');
    }
    for (const id of ids.values()) this.#waits(this.#job(id) as Job);
    const group = [...new Set([...together, ...ids.values()])].flatMap((id) => this.#job(id) ?? []);
    const up = state.computers.filter((c) => !this.#leaving.has(c.id) && c.state !== 'failed'), dealt = !this.#supervise && ids.size ? voice.sent(group.map((j) => j.task.title), up.length, up.filter((c) => !c.task && c.control !== 'you').length) : '';
    const quiet = state.talk.length;
    const done = new Set<string>(), refused = new Set<string>(), left = new Set<string>(), yours = new Set<string>(), begun = new Set<string>(), going = new Set<string>(), hinted: Job[] = [], moved: Job[] = [], again = new Set<Job>();
    const owed = new Set(plan.owed?.changes), raised: string[] = [];
    for (const c of [...owed, ...plan.changes]) {
      if (c.do === 'hint') {
        const names = chore.attached?.find(a => a.task === c.task)?.names;
        if (names === null) { plan.say = ''; continue; }
        if (names?.length) c.text += voice.attached(names);
      }
      const job = this.#job(c.task), gone = this.#book.gone.get(c.task);
      if (gone && (c.do === 'retry' || c.do === 'hint') && !owed.has(c)) { this.#revive(gone); if (c.do === 'hint') this.#amend(gone, c.text); }
      if (!job) continue;
      const { task } = job;
      if (task.state === 'done') {
        if (!remade(q, plan, c.task)) (job.noes?.length ? refused : c.do === 'hint' || c.do === 'retry' ? done : left).add(task.title);
        continue;
      }
      if (c.do === 'cancel' && !owed.has(c)) this.#cancel(job);
      if (c.do === 'first' || c.do === 'assign') {
        if (task.state !== 'queued' && job.asking?.kind !== 'first') moved.push(job);
        else if (owed.has(c)) continue;
        else if (c.do === 'first') this.#toFront(task);
        else job.pin = task.computer = at(c.computer);
      }
      if (c.do === 'retry') {
        if (again.has(job)) continue;
        if (task.state !== 'asking') going.add(task.title);
        else if (owed.has(c) || this.#onlyYou(task.id) || !this.#more(job).ok) yours.add(task.title);
        else again.add(job);
      }
      if (c.do === 'budget' && job.run && task.steady) {
        if (task.byCalls) { raised.push(voice.byCalls(task.title, job.run.step.calls)); continue; }
        const usd = Number(c.text);
        job.run.step.usd = job.limit.usd = task.steady.stopAt = usd;
        raised.push(voice.steadyBudget(task.title, usd));
        if (job.asking?.kind === 'limit' && this.#spent(job) < usd) { this.#more(job); job.limit.usd = task.steady.stopAt = usd; }
        else this.#relay.raise(task.id, this.#allowance(job));
      }
      if (c.do === 'until' && job.run && task.steady) { task.steady.until = c.text.trim(); this.#hint(job, `New stop condition. Ignore the previous one: ${task.steady.until}`); raised.push(voice.steadyUntil(task.title, task.steady.until)); }
      if (c.do === 'hint') { this.#hint(job, c.text); hinted.push(job); }
    }
    for (const { task } of hinted) if (this.#job(task.id) && task.state === 'asking') yours.add(task.title);
    for (const { task } of moved) if (this.#job(task.id)) (task.state === 'asking' ? yours : begun).add(task.title);
    for (const title of begun) going.delete(title);
    for (const title of done) left.delete(title);
    state.talk = state.talk.filter((m, i) => i < quiet || m.asks);
    const more: ((but: boolean) => string)[] = [];
    for (const [titles, words] of [[done, voice.alreadyDone], [refused, voice.leftRefused], [left, voice.leftDone], [yours, voice.askYou], [begun, voice.alreadyBegun], [going, voice.stillGoing]] as const) if (titles.size) more.push((but) => words([...titles], but));
    const full: string[] = [], also: string[] = [...raised, ...group.flatMap(({ task: { steady, title, byCalls }, run }) => byCalls ? [voice.byCalls(title, run?.step.calls ?? LIMIT.calls)] : steady ? [voice.steadyStart(title, steady.until, steady.stopAt)] : [])], owes = plan.owed?.power ?? [], power = [...plan.power, ...owes];
    const plain = (text: string) => text.replace(/\s/g, ''), unsaid = (x: Plan['power'][number]) => owes.includes(x) || !!plan.owed && !plain(plan.say).includes(plain(x.computer));
    for (const x of power) {
      const { computer, do: what } = x, c = state.computers.find((y) => y.name === computer);
      if (what === 'start' && c) { const r = this.#start(c.id); if (!r.ok && (r.why === 'no-memory' || r.why === 'no-measure')) full.push(computer); if (r.ok && unsaid(x)) also.push(voice.openedToo(computer)); }
    }
    this.#rouse();
    also.push(...this.#behind(group));
    const wants = [...ids.values(), ...plan.changes.filter((c) => c.do === 'assign' || c.do === 'retry').map((c) => c.task)].flatMap((id) => { const j = this.#job(id); return j && (j.task.state === 'queued' || j.first) ? [j.pin] : []; });
    for (const x of power) {
      const { computer, do: what } = x, c = state.computers.find((y) => y.name === computer);
      if (!c || what === 'start') continue;
      const others = state.computers.filter((x) => x !== c && !x.task && (x.state === 'on' && x.control !== 'you' || x.state === 'starting' || x.state === 'downloading')).length;
      const busy = this.#job(c.task)?.task.title;
      if (c.control === 'you' || this.#holding.has(c.id)) more.push((but) => voice.keptOn(computer, but));
      else if (c.task) more.push((but) => voice.busyOn(computer, busy ?? '', but));
      else if (needed(wants, c.id, others)) more.push((but) => voice.neededOn(computer, but));
      else if (c.state === 'starting' || c.state === 'downloading') more.push((but) => voice.notYetOn(computer, but));
      else if ((this.#does.shutDown({ computer: c.id }) as Reply).ok) {
        if (shutdownRequest(this.#planAsk(chore), computer) === 'delete') also.push(voice.shutForRemoval(computer));
        else if (unsaid(x)) also.push(voice.closedToo(computer));
      }
    }
    if (full.length) more.push(() => this.#free === null ? voice.noMeasureAgain(full) : voice.noRoomAgain(full));
    for (const words of also) more.push(() => words);
    const space = language === 'en' ? ' ' : '';
    const own = this.#supervise || up.length > 1 ? plan.say.trim() : apart(plan.say), told = [dealt, own].filter(Boolean).join(space);
    const bare = more.length > 0 && (!told || zh.checked.test(told));
    const said = [bare ? '' : told || voice.answered, ...more.map((words, k) => words(k === 0 && !bare))].filter(Boolean).join(space);
    if (!this.#supervise && (plan.computers.length || plan.power.length || plan.changes.length) && !more.length && !told) return;
    const last = together.length && chore.report && state.talk.find((m) => m.id === chore.report);
    const cards = ids.size ? { cards: group.map(j => j.task.id), skip: up.length ? dealt.length : 0 } : {};
    if (last) {
      state.talk = state.talk.map((m) => m === last ? { ...m, text: said, ...cards } : m);
      state.headline = { text: said, about: null };
      const k = this.#misc.heard.findLastIndex((h) => h.from === 'boss' && h.text === last.text);
      if (k >= 0) this.#misc.heard.splice(k, 1);
    } else {
      this.#say(said, ids.size === 1 ? [...ids.values()][0] as TaskId : null, cards);
      if (!this.#supervise && ids.size) chore.report = state.talk.at(-1)!.id;
    }
    this.#hear('boss', said);
    for (const id of ids.values()) { const job = this.#job(id); if (job) this.#askFirst(job); }
  }
  #onlyYou(id: TaskId): boolean {
    const job = this.#job(id);
    return job?.task.state === 'asking' && (!!job.submitted || !['failed', 'lost'].includes(job.asking?.kind ?? ''));
  }
  #hint(job: Job, text: string): void {
    this.#rethought(job);
    if (job.asking?.kind === 'first') { this.#add(job, `${job.first} User answered: ${text}`); this.#told(job); return; }
    this.#amend(job, text);
    if (job.attempt) this.#pass(job, job.attempt, text);
  }
  #pass(job: Job, at: Attempt, text: string): void {
    const c = this.#computer(at.computer);
    if (!c) return;
    void this.#inTurn(c.id, async () => {
      const agent = this.#agents.get(c.id);
      if (!at.began) { this.#handing.get(at.id)?.push(text); return OK; }
      if (!agent || !this.#still(job, at)) return OK;
      if (job.asking?.kind === 'hands') { (at.hints ??= []).push(text); return OK; }
      if (job.task.state !== 'working' || this.#reviewing(job)) return OK;
      if (c.control === 'you' || (c.control === 'paused' && !at.paused)) { (this.#misc.notes[c.id] ??= []).push(text); return OK; }
      await this.#hands.hint(agent, at.id, text);
      return OK;
    }).catch((e: unknown) => this.#log('hint', e)).then(() => this.#commit());
  }

  #left(id: TaskId): ComputerId | null { const job = this.#job(id); return job?.task.state === 'done' ? this.#computer(job.where ?? job.task.computer)?.id ?? null : null; }

  #sightsAt(job: Job, trip: string): string { return folder(this.#data, 'tasks', job.task.id, `${trip}-read`, 'sights'); }
  #look(job: Job, at: Attempt): void {
    const { id } = job.task, now = this.#looking.get(id), agent = this.#agents.get(at.computer);
    if (now) { now.more = true; return; }
    if (!agent) return;
    const one = { over: Promise.resolve(), more: false };
    this.#looking.set(id, one);
    one.over = (async () => {
      do {
        one.more = false;
        const page = await this.#hands.page(agent), sent = 0;
        if (this.#held(at.computer) || !this.#still(job, at)) return;
        if (page) keep(this.#sightsAt(job, at.id), { page, at: Date.now(), sent }, null, files.wipe);
      } while (one.more);
    })().catch((e: unknown) => this.#log('look', e)).finally(() => { this.#looking.delete(id); });
  }
  #catch(job: Job, at: Attempt): void {
    const agent = this.#agents.get(at.computer), sent = job.sends?.length ?? 0, before = this.#catching.get(job.task.id);
    if (!agent) return;
    const once = async () => {
      const [page, shot] = await Promise.all([this.#hands.page(agent), this.#hands.shot(agent, null).then((b) => Buffer.from(b), () => null)]);
      if (!this.#held(at.computer) && this.#still(job, at) && (page || shot)) keep(this.#sightsAt(job, at.id), { page, at: Date.now(), sent }, shot, files.wipe);
    };
    const bad = (e: unknown) => this.#log('catch', e);
    const mine = Promise.all([before, once().catch(bad), this.#rest(AGAIN).then(once).catch(bad)]);
    this.#catching.set(job.task.id, mine);
    void mine.finally(() => { if (this.#catching.get(job.task.id) === mine) this.#catching.delete(job.task.id); });
  }

  async #remains(job: Job, at: Attempt, agent: Agent, interrupted: () => boolean): Promise<{ left: Left; last: Buffer | null } | null> {
    const get = (name: string | null) => this.#hands.shot(agent, name).then((b) => Buffer.from(b), (e: unknown) => { if (e instanceof HandsError && e.why === 'offline') throw e; return null; });
    await Promise.all([this.#catching.get(job.task.id), this.#looking.get(job.task.id)?.over]);
    const page = await this.#hands.page(agent), last = await get(null), now = deed(job) && job.had ? await this.#hands.everywhere(agent) : null;
    if (interrupted()) return null;
    const trips = [...new Set([...(job.sends ?? []).map((x) => x.trip), at.id])], sends = job.sends ?? [], lastSent = sends.at(-1)?.at ?? 0;
    const all = trips.flatMap((trip) => sights(this.#sightsAt(job, trip)));
    const seen = all.filter((x): x is typeof x & { page: Page } => !!x.page && !(page && x.page.url === page.url && x.page.text === page.text));
    const vital = new Set<object>(), firsts = new Set<string>();
    for (let n = 1; n <= sends.length; n++) {
      const after = seen.filter((x) => x.sent === n), since = sends[n - 1]?.at ?? 0;
      for (const x of after) vital.add(x);
      const filled = seen.findLast((x) => x.at <= since + 200 && !x.sent && x.page.fields.some((f) => f.value || f.checked));
      if (filled) vital.add(filled);
    }
    const others = seen.filter((x) => !vital.has(x)).reverse().filter((x) => { const key = `${x.page.url}\n${x.page.text}`; return !firsts.has(key) && firsts.add(key); });
    const before = seen.filter((x) => vital.has(x) || others.slice(0, Math.max(0, 14 - vital.size)).includes(x)).map((x) => ({ page: x.page, sent: x.sent, after: x.at > lastSent }));
    const list: { at: number; note: string; raw: Buffer; small: Uint8Array | null }[] = [], final = last && thumb(last);
    const add = (raw: Buffer, order: number, note: string) => {
      if (list.length >= PICTURES - 1 || last?.equals(raw)) return;
      const small = thumb(raw);
      if (!alike(final, small) && !list.some((y) => y.raw.equals(raw) || alike(y.small, small))) list.push({ at: order, note, raw, small });
    };
    for (const [k, x] of all.entries()) if (x.sent && x.shot) { try { add(readFileSync(x.shot), k, `Immediately after submission ${x.sent}`); } catch (e) { this.#log('sight', e); } }
    const mine = at.shots ?? [];
    for (const x of [...mine.filter((y) => y.kept), ...mine.filter((y) => !y.kept).slice(-SHOTS)].reverse()) {
      if (list.length >= PICTURES - 1) break;
      const raw = await get(x.name);
      if (interrupted()) return null;
      if (raw) add(raw, all.length + mine.indexOf(x), 'During work');
    }
    list.sort((a, b) => a.at - b.at);
    return { last, left: {
      gives: gives(job), said: [job.said ?? '', ...(job.opened ? [`(The worker later reopened the result and said: ${job.opened})`] : [])].join('\n\n'), steps: this.#recent.get(job.task.id)?.plan ?? job.task.steps, page, before,
      sends: sends.map((x) => ({ trip: trips.indexOf(x.trip) + 1, what: x.what })),
      files: now && job.had && (now.length || job.had.length) ? compare(job.had, now) : null,
      shots: [...list.map(({ raw, note }) => ({ url: shotUrl(raw), note })), ...(last ? [{ url: shotUrl(last), note: 'Current screen' }] : [])],
    } };
  }

  #alone(job: Job | null): boolean { return !!job && (!this.#supervise || !!job.plain); }
  #endless(job: Job): boolean { return !!job.task.steady && untilTold(job.task.steady.until); }
  #passes(id: TaskId, has: { name: string }[]): Input[] {
    const from = this.#job(id)?.task;
    return from?.state !== 'done' ? [] : from.files.filter((f) => f.state === 'ready' && from.result && existsSync(this.#out(id, f.name)) && !has.some((x) => x.name === f.name)).map((f) => ({ name: f.name, task: id }));
  }
  async #newFiles(job: Job, agent: Agent): Promise<{ name: string; size: number }[]> {
    const { had } = job;
    if (!job.plain || !had) return (await this.#hands.files(agent)).filter((f) => job.makes.includes(f.name));
    const now = await this.#hands.everywhere(agent), names = new Set<string>();
    return now.filter((f) => !/(?:^|\/)[.~]|\.(?:crdownload|part|tmp)$/i.test(f.name) && !had.some((x) => x.name === f.name && x.size === f.size && x.changed === f.changed)).sort((a, b) => (b.changed ?? 0) - (a.changed ?? 0))
      .filter((f) => { const as = f.name.split('/').at(-1) ?? ''; return !names.has(as) && names.add(as); });
  }
  async #collect(job: Job, at: Attempt, here: () => boolean): Promise<boolean> {
    const agent = this.#agents.get(at.computer);
    if (!agent) throw new HandsError('offline');
    const turned = this.#since(job), interrupted = () => !here() || this.#held(at.computer) || turned();
    const all = await this.#bring(job, at, agent, interrupted, undefined, !!job.touched || !noFiles(job.text));
    if (!all) return false;
    this.#done(job, at, all.got, all.left);
    return true;
  }
  async #bring(job: Job, at: Attempt, agent: Agent, stop: () => boolean, noShot: () => boolean = () => false, files = true): Promise<{ got: string[]; left: number } | null> {
    const [list, screen] = await Promise.all([this.#leaves(job, agent).then(() => files ? this.#newFiles(job, agent) : []), noShot() ? null : this.#hands.shot(agent, null).then((b) => Buffer.from(b), (e: unknown) => { if (e instanceof HandsError && e.why === 'offline') throw e; return null; })]);
    if (stop()) return null;
    const kept = folder(this.#data, 'tasks', job.task.id, at.id), got: string[] = [], from = new Map<string, string>();
    let none = 0;
    for (const { name, size } of list) {
      const as = name.split('/').at(-1) ?? '';
      if (got.length >= MOST_FILES || size > MOST_FILE_BYTES || !safeName(as) || got.includes(as)) continue;
      try { await this.#hands.fetch(agent, name, join(kept, as)); got.push(as); from.set(as, name); } catch (e) {
        if (e instanceof HandsError && e.why === 'offline') throw e;
        if (e instanceof HandsError && e.why === 'not-found') none += 1; else this.#log('collect', e);
      }
      if (stop()) return null;
    }
    const [first] = list.filter((f) => [...from.values()].includes(f.name)), to = folder(this.#data, 'tasks', job.task.id, `${at.id}-read`);
    const seen = first ? await Promise.race([this.#hands.read(agent, first.name, to).then((x): Seen[] => [{ name: first.name.split('/').at(-1) ?? '', text: '', cut: false, pictures: x.pictures.map((p) => join(to, basename(p))) }], () => []), this.#rest(8000).then(() => [])]) : [];
    if (stop()) return null;
    this.#preview(job.task.id, at.id, seen, screen);
    return { got, left: list.length - got.length - none };
  }
  #done(job: Job, at: Attempt, got: string[], left = 0): void {
    const voice = this.#voice(job);
    const { task, run } = job, said = forUser(job.said ?? '', voice.folder).trim();
    job.makes = got;
    task.leaves = got.length ? ['file'] : ['deed', 'answer'];
    if (run) { run.shot = at.id; run.ending = 'reached'; }
    const { steady } = task;
    if (steady) steady.far = gist(said, this.#language(job));
    this.#finish(job, steady ? voice.steadySum(voice.took(this.#lasted(job)), steady.far, job.did) : (this.#notDone(job, 1)?.replace(/。$/, '') ?? gist(said, this.#language(job))) || voice.finishedShort, null, null, said || null, { left });
  }
  async #next(job: Job, at: Attempt, here: () => boolean): Promise<boolean> {
    const agent = this.#agents.get(at.computer), { steady } = job.task;
    if (!agent) throw new HandsError('offline');
    if (!steady || job.task.state !== 'working') return true;
    const raw = await Promise.race([this.#hands.shot(agent, null).then((b) => Buffer.from(b), () => null), this.#rest(3000).then(() => null)]);
    if (!here() || job.attempt !== at) return true;
    if (this.#held(at.computer)) return false;
    if (raw) this.#snap(job, raw);
    const c = this.#at(job);
    if (c) this.#clock(c);
    steady.far = gist(job.said ?? '', this.#language(job)) || steady.far;
    if (job.run?.ending || job.task.state !== 'working') return true;
    this.#onwards(job, null);
    return true;
  }

  async #review(job: Job, at: Attempt, boss: Boss, here: () => boolean): Promise<boolean> {
    const voice = this.#voice(job);
    const agent = this.#agents.get(at.computer);
    if (!agent) throw new HandsError('offline');
    const turned = this.#since(job), names = (await this.#hands.files(agent)).map((f) => f.name);
    const missing = job.makes.filter((m) => !names.includes(m));
    const interrupted = () => !here() || this.#held(at.computer) || turned();
    if (interrupted()) return false;
    const kept = folder(this.#data, 'tasks', job.task.id, at.id);
    for (const m of job.makes) if (!missing.includes(m)) {
      await this.#hands.fetch(agent, m, join(kept, m));
      if (interrupted()) return false;
    }
    if (missing.length) {
      if (here() && job.attempt === at) this.#back(job, voice.noFile(missing), voice.noFileShort(missing), deed(job) ? 0 : undefined);
      return true;
    }
    const shots = folder(this.#data, 'tasks', job.task.id, `${at.id}-read`);
    const read = async (name: string, k: number): Promise<Seen> => {
      const { text, pictures, cut } = await this.#hands.read(agent, name, folder(shots, String(k)));
      return { name, text, cut, pictures: pictures.map((p) => join(shots, String(k), basename(p))) };
    };
    const made: Seen[] = [], given: Seen[] = [];
    for (const [k, m] of job.makes.entries()) {
      made.push(await read(m, k));
      if (interrupted()) return false;
    }
    const remains = gives(job).length ? await this.#remains(job, at, agent, interrupted) : undefined;
    if (remains === null) return false;
    this.#preview(job.task.id, at.id, made, remains?.last ?? null);
    for (const [k, i] of job.inputs.entries()) if (!job.makes.includes(i.name)) {
      try { given.push(await read(i.name, 100 + k)); } catch (e) { if (!(e instanceof HandsError && e.why === 'cannot-read')) throw e; }
      if (interrupted()) return false;
    }
    for (const id of job.learns ?? []) { const x = this.#job(id), answer = x?.task.result?.answer; if (x && answer) given.push({ name: `Answer from “${x.task.title}”${x.accepted ? ' (unverified)' : ''}`, text: answer, cut: false, pictures: [] }); }
    const was = job.inputs.flatMap((i): Seen[] => { const seen = job.makes.includes(i.name) && this.#was(job, i.name); return seen ? [seen] : []; });
    let left = PICTURES - (remains && made.length ? Math.min(4, remains.left.shots.length) : 0);
    const show = (f: Seen, most: number): Seen => ({ ...f, pictures: f.pictures.slice(0, Math.min(most, left)).map((p) => { left -= 1; return dataUrl(p); }) });
    const { text } = job;
    const asked: ReviewAsk = { text, rules: job.task.rules, before: job.reasons, made: made.map((f) => show(f, 4)), was: was.map((f) => show(f, 2)), given: given.map((f) => show(f, 1)), touched: job.touched ?? false, ...(remains ? { left: { ...remains.left, shots: made.length ? remains.left.shots.slice(-4) : remains.left.shots } } : {}) };
    const verdict = await boss.review(asked);
    if (!here() || job.attempt !== at) return true;
    if (turned()) return false;
    // A new instruction invalidates the review already in progress.
    if ((verdict.result === 'pass' || deed(job)) && job.text !== text) return false;
    if (remains) this.#count(job, at);
    const twice = verdict.twice?.trim() ? this.#fallback(job).duplicate(excerpt(verdict.twice.trim(), this.#language(job) === 'en' ? 140 : 60)) : job.doubled;
    if (remains && verdict.result === 'pass' && twice) { this.#askAccept(job, voice.maybeTwice(job.task.title, twice, this.#whereTo(job, asked)), { twice: true }); return true; }
    if (verdict.result === 'pass') this.#finish(job, verdict.summary, verdict.unsure.trim() ? { what: verdict.unsure.trim().replace(/。$/, ''), rules: verdict.checks.filter((c) => c.is === 'unseen' && c.n > 0).map((c) => c.n - 1) } : null, null, verdict.answer ? cited(verdict.answer, asked, verdict, this.#language(job)) : null);
    else if (verdict.result === 'show') this.#show(job, verdict, this.#whereTo(job, asked));
    else if (verdict.result === 'send_back') this.#back(job, verdict.wrong, verdict.say, deed(job) ? verdict.lacks : undefined);
    else this.#askAccept(job, verdict.say || null, { more: verdict.options.slice(0, 2), unchecked: verdict.checks.every((c) => c.is === 'unseen') });
    return true;
  }

  #count(job: Job, at: Attempt): void {
    const n = (job.sends ?? []).filter((x) => x.trip === at.id).length;
    if (at.allow !== undefined && n > at.allow) job.doubled = this.#voice(job).sentMore(n, at.allow);
  }
  #whereTo(job: Job, { left }: ReviewAsk): string | null {
    const name = this.#at(job)?.name;
    return name ? this.#voice(job).where(name, left?.page?.title && excerpt(left.page.title, this.#language(job) === 'en' ? 80 : 40)) : null;
  }
  #back(job: Job, wrong: string, short: string, lacks?: number): void {
    const voice = this.#voice(job);
    const { task } = job;
    const c = this.#at(job);
    job.back += 1;
    job.kept = undefined;
    job.reasons = [...job.reasons.filter((r) => !zh.incomplete.test(r)), wrong].slice(-4);
    job.past = [...task.steps.filter((s) => s.state !== 'todo'), { text: voice.step.review, state: 'sent-back', note: voice.revise(short) }];
    job.held = 0;
    this.#steps(job, []);
    this.#forget(job);
    if (job.back > TWICE || !c) { this.#askAccept(job, voice.backTwice(task.title, short)); return; }
    this.#again(job, c, true, lacks);
    this.#say(voice.back(task.title, short), task.id);
  }

  #show(job: Job, v: Verdict, where: string | null): void {
    const { task } = job, c = this.#at(job), dark = v.checks.filter((x) => x.main && x.is === 'unseen').map((x) => x.rule), right = v.checks.filter((x) => x.is === 'right').map((x) => x.rule);
    job.past = [...task.steps.filter((s) => s.state !== 'todo'), { text: this.#voice(job).step.review, state: 'sent-back', note: this.#voice(job).showNote }];
    job.held = 0;
    this.#steps(job, []);
    if (job.showed || !c) { this.#forget(job); this.#askAccept(job, this.#voice(job).stillUnsure(task.title, right.slice(0, 5), dark.length ? dark.slice(0, 5) : [this.#fallback(job).source], where), { unchecked: true }); return; }
    job.showed = true;
    job.kept ??= job.said;
    job.reasons = [...job.reasons.filter((r) => !zh.incomplete.test(r)), `The screen did not show whether the action succeeded. This is a request for evidence, not a correction. ${(v.show ?? '').replace(/。$/, '')}. Open the view showing the outcome and leave it on screen. Never resubmit or start over.`].slice(-4);
    this.#forget(job);
    this.#again(job, c, true, 0);
    this.#say(this.#voice(job).showAgain(task.title), task.id);
  }

  #preview(task: TaskId, attempt: string, made: Seen[], screen: Buffer | null): void {
    const to = join(this.media, task, attempt, '1.png');
    try { folder(this.media, task, attempt); rmSync(to, { force: true }); } catch (e) { this.#log('preview', e); return; }
    if (screen) try { remakeScreen(screen, join(dirname(to), 'screen.png')); } catch (e) { this.#log('preview', e); }
    for (const { name, pictures: [first] } of made) if (first) try { remake(first, to, kindOf(name) === 'sheet'); return; } catch (e) { this.#log('preview', e); }
  }

  #finish(job: Job, summary: string, unsure: Unsure | null = null, accepted: 'failed' | 'unchecked' | 'twice' | null = null, answer: string | null = null, alone: { left: number } | null = null): void {
    const voice = this.#voice(job);
    const where = this.#at(job)?.id ?? job.where ?? null, name = this.#computer(where)?.name ?? null;
    const { task } = job, last = job.run ? job.run.shot : job.attempt?.id ?? job.handed;
    const flag = this.#at(job)?.flag ?? 'teal';
    const kept = last ? join(this.#data, 'tasks', task.id, last) : null;
    const have = job.makes.filter((m) => kept && existsSync(join(kept, m)));
    for (const m of have) files.keepCopy(join(kept as string, m), this.#out(task.id, m));
    const there = (file: string) => { const at = `${task.id}/${last}/${file}`; return existsSync(join(this.media, at)) ? at : ''; };
    const screen = there('screen.png'), shown = have.length ? there('1.png') : screen;
    const why = job.run?.ending, left = this.#notDone(job, alone ? 2 : 1), gone = left !== null && alone && !alone.left ? absent(job.text, job.noes ?? [], [...have, ...(job.had ?? []), ...job.inputs].map((f) => typeof f === 'string' ? f : f.name), left) : [];
    const space = this.#language(job) === 'en' ? ' ' : '';
    const no = left === null ? null : left + (gone.length ? space + voice.notSeen(gone) : '');
    const told = alone || gives(job).includes('answer') ? forUser(answer ?? job.said ?? '', voice.folder) || summary : summary;
    const steps = task.steady ? [] : unsaid(this.#skipped(job), told), unseen = unsaid(gone, told);
    const also = [steps.length && voice.missed(steps), unseen.length && voice.notSeen(unseen)].filter(Boolean).join(space);
    this.#forget(job);
    this.#leave(job);
    this.#relay.revoke(task.id);
    job.attempt = null;
    job.accepted = accepted !== null;
    this.#noWas(job);
    if (task.steady && job.did !== undefined) task.steady.did = job.did;
    const kind = kindOf(have[0] ?? '');
    Object.assign(task, {
      state: 'done', computer: name === null ? task.computer : where, question: null, line: '', redo: null, finishedAt: Date.now(), waitsFor: null,
      files: have.map((name): TaskFile => ({ id: this.#book.id('f'), name, kind: kindOf(name), state: 'ready' })),
      // An interrupted round can still have pending steps.
      steps: barred(unmarked(task.steps), job.noes).map((s) => s.state === 'sent-back' || (task.steady || job.noes?.length) && s.state === 'todo' ? s : { ...s, state: 'done' }),
      result: { summary, unsure, ...(also ? { also } : {}), ...(task.steady ? { stopped: why !== 'reached' } : {}), preview: shown, look: have.length > 1 ? 'stack' : kind === 'image' || !have.length ? 'flat' : 'page', flag, where: name, ...(screen ? { screen } : {}), ...(alone ? { answer } : gives(job).includes('answer') ? { answer: answer ?? (job.said?.trim() || null) } : {}), ...(accepted ? { accepted: true } : {}), ...(alone ? { plain: true } : {}) },
    } satisfies Partial<Task>);
    this.#markOmission(job);
    for (let k = 1; k <= job.tries; k++) for (const x of ['', '-read']) try { files.wipe(join(this.#data, 'tasks', task.id, `${task.id}-${k}${x}`)); } catch (e) { this.#log('wipe', e); }
    for (const x of this.#book.jobs.values()) if (x.after.includes(task.id)) { x.after = x.after.filter((a) => a !== task.id); if (x.plain) x.inputs.push(...this.#passes(task.id, x.inputs)); this.#waits(x); x.task.files = this.#files(x, 'unfinished');
      if (x.follows === task.id && x.task.state === 'queued') { if (!x.pin && name !== null) x.pin = x.task.computer = where; this.#toFront(x.task); }
    }
    const { tasks } = this.state;
    const batch = tasks.filter((t) => (t.finishedAt ?? 0) > this.#misc.allDoneAt).length;
    if (tasks.every((t) => t.state === 'done')) { const since = this.#misc.allDoneAt; this.#misc.allDoneAt = Date.now(); if (batch > 1 && !tasks.some((t) => t.steady && (t.finishedAt ?? 0) > since)) { { const now = tasks.filter((t) => (t.finishedAt ?? 0) > since), took = (t: Task) => !!this.#job(t.id)?.accepted, name = (t: Task) => t.title; this.#say(!this.#supervise ? voice.finishedAll(batch, now.filter((t) => this.#job(t.id)?.noes?.length).map(name)) : voice.allDone(batch, now.filter((t) => t.result?.unsure && !took(t)).map(name), now.filter(took).map(name)), null, { folded: now.map(t => t.id) }); return; } } }
    if (task.steady) { this.#say(why === 'reached' ? voice.steadyReached(task.title, task.steady.until, summary) : voice.steadyStopped(task.title, summary), task.id, { folded: [task.id] }); return; }
    if (alone) { this.#say(voice.finished(task.title, have, alone.left, no, job.brushed ? toldOf(forUser(job.said ?? '', voice.folder), true) : ''), task.id, !alone.left ? { folded: [task.id] } : no === null ? {} : { text: voice.finished(task.title, have, alone.left, '') }); return; }
    const passed = accepted === 'twice' ? voice.acceptedTwice(task.title) : accepted ? voice.accepted(task.title, accepted === 'unchecked') : voice.passed(task.title, summary, unsure?.what ?? null);
    this.#say(accepted ? passed : [passed, no].filter(Boolean).join(space), task.id, accepted || unsure ? { text: passed } : { folded: [task.id] });
  }
  async #reply(job: Job, at: Attempt, question: Extract<Chore, { kind: 'reply' }>['question'], boss: Boss, here: () => boolean): Promise<boolean> {
    const said = [...this.#misc.heard.filter((m) => m.from === 'user').map((m) => m.text)];
    const answer = await boss.reply({ task: job.text, said, question: question.text });
    const agent = this.#agents.get(at.computer);
    if (!here() || job.attempt !== at) return true;
    if (answer && agent) {
      if (this.#held(at.computer)) return false;
      try { await this.#send(job, at, agent, question.id, { text: answer }); this.#add(job, `${question.text} User answered: ${answer}`); return true; } catch (e) { if (!(e instanceof HandsError) || e.why !== 'not-now') throw e; return true; }
    }
    const now = agent && await this.#checkHands(agent);
    if (!here() || job.attempt !== at || (now !== undefined && (now?.job !== at.id || now.state !== 'asking'))) return true;
    this.#ask(job, { kind: 'hands', question }, { kind: 'ask', text: question.text, options: [] });
    return true;
  }

  #long(t: Task): void {
    const r = this.#recent.get(t.id);
    if (t.state !== 'working' || !r?.step || (!r.stale && r.count < MANY_ACTIONS && Date.now() - r.since < LONG_STEP / this.#pace)) return;
    const minutes = Math.round((Date.now() - r.since) / 60_000);
    if (this.#glance(t.id, `Still on the same step after ${minutes ? `${minutes} minutes and ` : ''}${r.count} actions`)) Object.assign(r, { since: Date.now(), count: 0 });
  }
  #glance(id: TaskId, why: string): boolean {
    const job = this.#job(id), at = job?.attempt, r = this.#recent.get(id);
    if (!job || this.#alone(job) || !at?.began || !r || this.#glancing.has(id) || this.state.trouble || at.paused || this.#held(at.computer) || job.task.state !== 'working' || this.#reviewing(job)) return false;
    if (Date.now() - r.looked < GLANCE_GAP / this.#pace) return false;
    r.looked = Date.now();
    this.#glancing.add(id);
    delete r.stale;
    const { run, text } = job, turned = this.#since(job), until = job.task.steady?.until;
    const stale = () => { if (!turned() && job.text === text && job.task.steady?.until === until) return false; Object.assign(r, { stale: true, looked: 0 }); return true; };
    if (run?.ending) { this.#glancing.delete(id); return false; }
    if (run) run.looks += 1;
    const holder = `boss/watch-${id}${run ? `~${run.looks}` : ''}`;
    void (async () => {
      const agent = this.#agents.get(at.computer);
      if (!agent) return;
      const { steady } = job.task;
      if (run && steady) {
        const [raw, page] = await Promise.all([this.#hands.shot(agent, null).then((b) => Buffer.from(b), () => null), this.#hands.page(agent).catch(() => null)]);
        const over = () => stale() || this.#closing || !this.#still(job, at) || job.task.state !== 'working' || at.paused || this.#held(at.computer) || this.#reviewing(job) || !!run.ending;
        if (over()) return;
        const small = raw && thumb(raw), same = small && r.last ? alike(small, r.last) : null;
        r.last = small;
        if (raw) this.#snap(job, raw);
        const look = await this.#boss(holder, this.#language(job)).steady({ text: job.text, until: steady.until, rules: job.task.rules, hints: job.hints, told: run.told, far: steady.far, why, steps: r.plan.length ? r.plan : job.task.steps, actions: r.actions, said: null, page, same, screen: raw && shotUrl(raw), touched: job.touched ?? false });
        if (over()) return;
        const hint = this.#saw(job, look);
        if (!hint) { r.fine = true; return; }
        if (look.same_as === 0) { job.hints = [...job.hints, hint]; await this.#hands.hint(agent, at.id, hint); return; }
        await this.#pause(job, at);
        if (!at.paused || !this.#still(job, at) || job.task.state !== 'working') return;
        this.#ask(job, { kind: 'watch' }, { kind: 'ask', text: look.tell.trim(), options: this.#words.goOn });
        return;
      }
      const screen = await this.#hands.shot(agent, r.shot).then((b) => `data:image/${b[0] === 0x89 ? 'png' : 'webp'};base64,${Buffer.from(b).toString('base64')}`, () => null);
      // Discard the screenshot if the user took over during capture. It may contain a password.
      if (stale() || this.#held(at.computer)) return;
      const look = await this.#boss(holder, this.#language(job)).watch({ text: job.text, rules: job.task.rules, steps: r.plan.length ? r.plan : job.task.steps, actions: r.actions, hints: job.hints, why, screen, bare: !job.makes.length, touched: job.touched ?? false });
      if (stale() || look.result === 'fine' || !this.#still(job, at) || job.task.state !== 'working' || at.paused || this.#held(at.computer) || this.#reviewing(job)) return;
      const busy = job.busy ?? [];
      if (look.kind === 'busy') {
        if (busy.length >= NAGS) return;
        job.busy = [...busy, job.hints.length + 1];
      }
      if (look.kind === 'wrong' && look.same_as > 0 && !busy.includes(look.same_as)) {
        await this.#pause(job, at);
        if (!at.paused || !this.#still(job, at) || job.task.state !== 'working') return;
        this.#ask(job, { kind: 'watch' }, { kind: 'ask', text: look.tell.trim(), options: this.#words.goOn });
      } else { job.hints = [...job.hints, look.hint]; await this.#hands.hint(agent, at.id, look.hint); }
    })().then(() => { if (!r.stale) delete job.blind; }, async (e: unknown) => {
      this.#log('watch', e);
      if (this.state.trouble || !this.#still(job, at)) return;
      if (stale() || job.task.state !== 'working' || run?.ending || !this.#blinded(job, e instanceof BossError && e.why === 'limit')) return;
      await this.#pause(job, at);
      if (at.paused && this.#still(job, at) && job.task.state === 'working' && !run?.ending) this.#askBlind(job);
    }).finally(() => {
      this.#glancing.delete(id);
      if (run) { delete run.pendingLook; const now = this.#relay.used(holder); run.watched += now.usd; run.asked = (run.asked ?? 0) + now.calls; }
      if (!this.#closing) { this.#relay.revoke(holder); this.#commit(); }
    });
    return true;
  }

  async #poke(c: Computer): Promise<void> {
    const job = this.#job(c.task), at = job?.attempt, agent = this.#agents.get(c.id);
    const matters = () => !!job && !!at && c.state === 'on' && this.#still(job, at) && c.control === 'ai' && !this.#resuming.has(at)
      && (job.task.state === 'working' || (this.#holding.has(c.id) && job.asking?.kind === 'hands'));
    if (!agent || !at || !job || !matters()) { if (at) this.#idle.delete(at); this.#deaf.delete(c.id); return; }
    if (this.#poking.has(c.id)) return;
    this.#poking.add(c.id);
    const from = this.#deaf.get(c.id)?.at ?? Date.now();
    const seen = await this.#hands.now(agent).catch((e: unknown) => e instanceof HandsError && e.why === 'offline' ? undefined : null);
    this.#poking.delete(c.id);
    const twice = this.#idle.delete(at);
    if (seen !== undefined || !matters()) {
      this.#deaf.delete(c.id);
      if (matters() && !this.#held(c.id) && at.began && seen?.job === at.id && seen.state === 'paused' && !this.state.trouble) {
        if (!twice) this.#idle.add(at);
        else { at.paused = false; await this.#resume(job, at, { touched: false, note: '' }); }
      }
      return;
    }
    const now = Date.now(), ms = (this.#deaf.get(c.id)?.ms ?? 0) + Math.min(now - from, ONE_MISS / this.#pace);
    this.#deaf.set(c.id, { ms, at: now });
    if (ms >= DEAF / this.#pace && job) this.#lost(job, c, true);
  }
  #lost(job: Job, c: Computer, threeMinutes: boolean): void {
    this.#deaf.delete(c.id);
    this.#holding.get(c.id)?.resolve(false);
    const note = [job.attempt?.touched, ...(this.#misc.notes[c.id] ?? [])].filter(Boolean).join('\n');
    if (note) this.#add(job, note);
    delete this.#misc.notes[c.id];
    if (job.run && !job.run.ending && ++job.run.fails < STEADY_FAILS) {
      this.#leave(job);
      this.#requeue(job, null);
      this.#say(this.#voice(job).restarted(c.name), job.task.id);
      void this.#restart(c);
      this.#commit();
      return;
    }
    this.#stuck(job, this.#voice(job).lost(c.name, threeMinutes), 'lost');
    this.#forget(job);
    this.#relay.revoke(job.task.id);
    job.allow = this.#allowed(job);
    job.attempt = null;
    this.#commit();
  }

  #retired(): State['trouble'] {
    for (const role of ['boss', 'hands'] as const) if (!this.#catalog.find(this.state.models[role])) return { kind: 'model', role };
    if (this.#misc.firstModel && this.state.providers.some(p => p.state === 'ok')) {
      for (const role of ['boss', 'hands'] as const) {
        const provider = this.#catalog.find(this.state.models[role])?.provider;
        if (!this.state.providers.some(p => p.id === provider && p.state === 'ok')) return { kind: 'model', role, first: true };
      }
      delete this.#misc.firstModel;
    }
    return null;
  }
  #keyed(): boolean { const at = this.#catalog.find(this.state.models.boss)?.provider; return this.state.providers.some((p) => p.id === at && p.state !== 'none' && p.state !== 'bad'); }
  #noKey(): void { const provider = this.#catalog.find(this.state.models.boss)?.provider; if (provider && !this.state.trouble) this.state.trouble = this.#retired() ?? { kind: 'key', provider }; }

  async #check(provider: string, plain: string | null): Promise<void> {
    if (!plain && this.#checking.has(provider)) return;
    const check = Symbol();
    this.#checking.set(provider, check);
    const answer = await this.#relay.check(provider, plain ?? undefined).catch(() => 'offline' as const);
    const p = this.state.providers.find((x) => x.id === provider);
    if (this.#checking.get(provider) !== check) return;
    this.#checking.delete(provider);
    if (!p || this.#closing || (plain && p.key !== mask(plain))) return;
    const before = plain ? this.#before.get(provider) : undefined;
    if (plain) this.#before.delete(provider);
    if (before && answer !== 'ok') {
      Object.assign(p, before);
      this.#say(answer === 'bad' ? this.#words.keyNotTaken : this.#words.keyNotChecked);
      if (answer === 'offline') await this.#trouble({ kind: 'offline' });
      this.#commit();
      this.#go();
      return;
    }
    if (answer !== 'offline') this.#unsure.delete(provider); else if (plain) this.#unsure.add(provider);
    p.state = answer === 'bad' ? 'bad' : this.#unsure.has(provider) ? 'checking' : 'ok';
    if (plain && answer !== 'bad') {
      this.#relay.setKey(provider, plain);
      const save = (this.#saving.get(provider) ?? Promise.resolve()).then(() => this.#keepKey(provider, plain));
      this.#saving.set(provider, save);
      await save;
      if (this.#saving.get(provider) !== save) return;
      this.#saving.delete(provider);
    }
    if (answer === 'bad') this.#relay.setKey(provider, null);
    this.#catalog.choices();
    if (answer === 'ok') this.#catalog.refresh(provider, true);
    const { trouble } = this.state;
    if (answer === 'offline') await this.#trouble({ kind: 'offline' });
    else if (answer === 'bad' && trouble?.kind === 'offline') await this.#trouble(this.#keyed() ? null : { kind: 'key', provider: p.id });
    else if (answer === 'ok' && (this.#misc.firstModel || (trouble?.kind === 'key' ? this.#keyed() : trouble))) await this.#trouble(null);
    this.#commit();
    this.#go();
  }
  async #keepKey(provider: string, plain: string): Promise<void> {
    for (let k = 0; k < 3; k++) {
      try { await this.#secrets.set(provider, plain); return; } catch (e) { this.#log('secrets', e); await this.#rest(500); }
    }
    this.#say(this.#words.keyNotSaved);
  }
  async #recheck(): Promise<void> {
    const p = this.state.providers.find((x) => x.id === this.#catalog.find(this.state.models.boss)?.provider && x.state !== 'none');
    if (p && this.#unread.has(p.id)) {
      const key = await this.#readKey(p);
      if (!key) return;
      this.#unread.delete(p.id);
      this.#relay.setKey(p.id, key);
    }
    if (p) await this.#check(p.id, null);
  }
  async #trouble(t: State['trouble']): Promise<void> {
    t = this.#retired() ?? t;
    if (this.#closing || JSON.stringify(t) === JSON.stringify(this.state.trouble)) return;
    const was = this.state.trouble;
    this.state.trouble = t;
    if (t?.kind === 'key') { const p = this.state.providers.find((x) => x.id === t.provider); if (p) p.state = 'bad'; }
    if (was && !t) {
      if (was.kind !== 'model') this.#say(was.kind === 'key' ? this.#words.keyGood : this.#words.online);
      for (const id of this.#unsure) void this.#check(id, null);
    }
    for (const c of this.state.computers) this.#clock(c);
    this.#commit();
    await Promise.all(this.state.computers.map(async (c) => {
      const job = this.#job(c.task), at = job?.attempt;
      if (!job || !at || job.task.state !== 'working' || this.#held(c.id)) return;
      if (t) {
        await this.#pause(job, at);
        await this.#onward(job, at);
        return;
      }
      if (at.paused || (at.touched !== undefined && await this.#pausedNow(job, at)
        && at.touched !== undefined && !this.#held(c.id) && !this.state.trouble && job.task.state === 'working')) {
        await this.#resume(job, at, { touched: false, note: '' });
      }
    }));
    this.#commit();
    this.#go();
  }

  #job(id: TaskId | null): Job | null { return id ? this.#book.jobs.get(id) ?? null : null; }
  #computer(id: ComputerId | null): Computer | null { return this.state.computers.find((c) => c.id === id) ?? null; }
  #at(job: Job): Computer | null { return this.state.computers.find((c) => c.task === job.task.id) ?? null; }
  #toEnd(t: Task): void { this.state.tasks = [...this.state.tasks.filter((x) => x !== t), t]; }
  #toFront(t: Task): void { this.state.tasks = [t, ...this.state.tasks.filter((x) => x !== t)]; }
  #waits(job: Job): void { const first = this.#job(job.after[0] ?? null); job.task.waitsFor = first ? { task: first.task.id, name: first.short } : null; }
  #carryOn(job: Job, now: Step[]): Step[] {
    const from = job.past.length - (job.held ?? 0), next = onward(job.past.slice(from), job.task.steps.slice(job.past.length), now);
    job.past = [...job.past.slice(0, from), ...next.held];
    job.held = next.held.length;
    return next.now;
  }
  #steps(job: Job, now: Step[]): void { const all = [...job.past, ...now], { question } = job.task; job.task.steps = question ? marked(unbarred(barred(all, job.noes), job.noes, true), question.text, this.#voice(job).step.yours) : barred(all, job.noes); }
  #files(job: Job, state: TaskFile['state']): TaskFile[] {
    const used = job.inputs.flatMap((i): TaskFile[] => {
      const id = 'user' in i ? i.user : this.#job(i.task)?.task.files.find((f) => f.name === i.name && f.state === 'ready')?.id;
      return id && !job.makes.includes(i.name) ? [{ id, name: i.name, kind: kindOf(i.name), state: 'ready' }] : [];
    });
    return [...job.makes.map((name, k): TaskFile => ({ id: `${job.task.id}/${k}`, name, kind: kindOf(name), state })), ...used];
  }
  #clock(c: Computer): void {
    const t = this.#job(c.task)?.task;
    if (!t) { c.clock = null; return; }
    const now = Date.now();
    const spent = c.clock ? c.clock.spent + (c.clock.since === null ? 0 : now - c.clock.since) : 0;
    c.clock = { spent, since: c.state === 'on' && !this.state.trouble && t.state === 'working' && c.control === 'ai' ? now : null };
  }
  #talk(from: 'user' | 'boss', text: string, more: Partial<Message> = {}): void {
    this.state.talk = recent([...this.state.talk, { id: this.#book.id('m'), from, text, to: null, asks: null, at: Date.now(), ...more, ...(more.asks ? { questionFor: more.asks } : {}) }]);
  }
  #say(text: string, about: TaskId | null = null, more: Partial<Message> = {}): void { this.state.headline = { text, about }; this.#talk('boss', text, more); }
  #hear(from: 'user' | 'boss', text: string): void { this.#misc.heard = [...this.#misc.heard.slice(-39), { from, text }]; }
  #rest(ms: number): Promise<void> { return new Promise((ok) => setTimeout(ok, ms / this.#pace)); }
  #log(what: string, e: unknown): void {
    const why = e instanceof HandsError || e instanceof MachineError || e instanceof BossError ? `${e.name} ${e.why}` : `${(e as Error)?.name ?? 'error'} ${(e as NodeJS.ErrnoException)?.code ?? ''}`;
    console.error(`${new Date().toISOString()} ${what}: ${why}`);
  }

  /** Keep pending changes in memory and retry on the next save. */
  #save(): void {
    for (const id of this.#glancing) {
      const run = this.#job(id)?.run;
      if (!run) continue;
      const { calls, usd } = this.#relay.used(`boss/watch-${id}~${run.looks}`);
      run.pendingLook = { calls, usd };
    }
    try { this.#book.save(); this.state.diskFull = false; }
    catch (e) {
      if (storeError(e, this.#data).why === 'full') this.state.diskFull = true;
      this.#log('store', e);
    }
  }
  #commit(): void {
    if (this.#closing || this.#arranging) return;
    for (const job of this.#book.jobs.values()) {
      job.task.redoes = this.#redoes(job);
      if (job.task.byCalls && (job.task.state === 'working' || job.task.byCalls.stop !== job.limit.calls)) this.#showSpent(job);
    }
    this.state.thinking = !this.state.trouble && this.#book.chores.some((x) => x.kind === 'plan');
    this.#tally();
    this.#save();
    const update: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(this.state)) { const json = JSON.stringify(v); if (this.#sent.get(k as keyof State) !== json) { this.#sent.set(k as keyof State, json); update[k] = v; } }
    if (Object.keys(update).length) this.onUpdate(update as Update);
  }
}

type Given = { id: FileId; name: string };

function availableName(name: string, used: Set<string>): string {
  const ext = extname(name), stem = name.slice(0, name.length - ext.length);
  let as = name;
  for (let k = 2; used.has(as.toLowerCase()); k++) as = `${stem} (${k})${ext}`;
  return as;
}
const age = (id: string): number => Number(id.replace(/\D/g, ''));
const gives = (job: Job): Gives[] => (job.task.leaves ?? []).filter((x) => x !== 'file');
const deed = (job: Job): boolean => gives(job).includes('deed');
const keepLast = (at: Attempt | null): void => { const x = at?.shots?.at(-1); if (x) x.kept = true; };
const cited = (answer: string, q: ReviewAsk, v: Verdict, language: Settings['language']): string => {
  const from = sources(q, v).map((p) => {
    const title = excerpt(p.title, language === 'en' ? 80 : 40) || words(language).page, host = URL.parse(p.url)?.host ?? p.url.slice(0, 60);
    return language === 'en' ? `“${title}” (${host})` : `“${title}”（${host}）`;
  });
  return from.length ? `${answer}\n\n${words(language).seenAt([...new Set(from)], new Date())}` : answer;
};
const shotUrl = (b: Buffer): string => `data:image/${b[0] === 0x89 ? 'png' : b[0] === 0xff ? 'jpeg' : 'webp'};base64,${b.toString('base64')}`;
const takes = (job: Job | null): { name: string; from: TaskId }[] => (job?.inputs ?? []).flatMap((i) => 'task' in i ? [{ name: i.name, from: i.task }] : []);
function marked(steps: Step[], text: string, yours: string): Step[] {
  const plain = unmarked(steps);
  return plain.some((s) => s.state === 'doing') ? plain.map((s) => s.state === 'doing' ? { ...s, state: 'asking', note: text } : s)
    : plain.length ? [...plain, { text: yours, state: 'asking', note: text }] : [];
}
const unmarked = (steps: Step[]): Step[] => steps.filter((s) => s.state !== 'asking' || (s.text !== words('zh').step.yours && s.text !== words('en').step.yours)).map((s) => s.state === 'asking' ? { ...s, state: 'doing', note: null } : s);
function fromStart(own: string, language: Settings['language']): string {
  if (language === 'en') {
    const short = [...own].length > 200 ? excerpt(own, 200, '…') : /[.!?…]$/.test(own) ? own : own + '.';
    return short + ' ' + words(language).fromStart;
  }
  const all = [...own], short = all.length > 200 ? `${all.slice(0, 200).join('')}……` : /[。！？…][”）]?$/.test(own) ? own : `${own.replace(/[\s，、；：,;:.]+$/, '')}。`;
  return zh.restart.test(short) ? short : short + words(language).fromStart;
}
/** Updates target copies in the work folder. The original files stay on the user computer. */
const onIt = (names: string[]) => { const list = names.map((n) => `“${n}”`).join('、'); return `Edit the work folder copies of ${list} in place and save under the same names. The user already approved overwriting ${list}. Do not ask again. The originals on the user computer are untouched.`; };
// Remove internal observation IDs before showing text to the user.
const noCodes = (text: string): string => /(?:obs|request)-[0-9a-f]{12}/.test(text) ? text
  .replace(new RegExp(zh.parenthesizedIds, 'g'), '')
  .replace(new RegExp(zh.inlineIds, 'g'), (match: string, offset: number, line: string) =>
    /[a-z0-9]/i.test(line[offset - 1] ?? '') && /[a-z0-9]/i.test(line[offset + match.length] ?? '') ? ' ' : '')
  .replace(/([（(])[，、；,; ]+/g, '$1').replace(/[，、；,; ]+([）)。])/g, '$1').replace(/[（(][）)]/g, '').replace(/([，；。！？])[，、；]+/g, '$1').replace(/^[，、；]+/gm, '') : text;
const forUser = (text: string, name: string): string => noCodes(noFolder(text, name));
const touchedNote = (note: string) => `The user just took over and may have made changes. Inspect the current state before continuing. ${note && `User message: ${note}`}`;
const steadyText = ({ plain, task: { steady, rules } }: Job): string[] => plain ? (steady && untilTold(steady.until) ? ['No stop condition was given. Continue round after round without asking whether to proceed. If you must stop, report progress and leave windows and pages open.'] : []) : [`Ongoing task. Stop condition: ${steady?.until ?? ''}. Start each new round immediately. Never stop after one round or ask whether to continue. Still ask whenever approval is required. No file or summary is needed. If forced to stop, report progress and the total count in your conclusion. Leave windows and pages open.

Ongoing constraints:
${rules.map((x) => `- ${x}`).join('\n')}`];
function gist(said: string, language: Settings['language']): string {
  const line = said.replace(/^[#>*\-\s]+|\*\*|`/gm, '').split('\n').find(x => x.trim()) ?? '';
  const [one = ''] = line.split(/(?<=[。！？])|(?<=[.!?])\s+/);
  const summary = one.trim().replace(/[。：:.]$/, '');
  return language === 'en' ? excerpt(summary, 140, '…') : excerpt(summary, 60, '……');
}
const callsOf = (x: OrderLine) => x.journal?.rounds.flat() ?? [];
const didOf = (x: OrderLine): string[] => [...new Set(callsOf(x).flatMap((c) => c.result?.did ?? []))];
const apart = (text: string): string => text.trim().split(/(?<=[。；！？])/).filter((x) => !zh.parallel.test(x)).join('');
const same = (a: Listed, b: Listed): boolean => a.name === b.name && a.size === b.size && a.changed === b.changed;
const leftBy = (had: Listed[], there: Listed[]): Listed[] => there.filter((f) => !had.some((x) => same(x, f) || f.changed !== undefined && x.size === f.size && x.changed === f.changed));
const NO_FILES = zh.noFiles;
const WANTS = zh.wantsFile;
const noFiles = (text: string): boolean => { const rest = text.replace(NO_FILES, ''); return rest !== text && !WANTS.test(rest); };
const names = (text: string, name: string): boolean => { const all = text.toLowerCase(), as = (name.split('/').at(-1) ?? '').toLowerCase(), stem = as.replace(/\.[^.]*$/, ''); return all.includes(as) || stem.length > 1 && all.includes(stem); };
const ELSEWHERE = zh.outsideWorkFolder;
const oldNote = (names: string[]) => `The work folder already contained ${names.map((n) => `“${n}”`).join('、')} before this task. Use originals for inspection or editing. For new work, start fresh. Never submit an old file. If no name was specified, choose a unique filename without asking. Only when a requested name conflicts, use ask_user once for permission to overwrite. If approved, write directly without rm, mv or cp. Otherwise keep the original and finish under a new name.`;
function newComputerNote(job: Job, computer: ComputerId): string[] {
  if (!job.created?.length) return [];
  const here = job.created.find((c) => c.id === computer);
  return [here ? `This is the newly created computer “${here.name}”. Work here. Report only the task outcome and omit computer creation.`
    : `The app already created “${job.created.map((c) => c.name).join('”、“')}”. Skip creation and questions about it. Only do the work assigned to this computer. Omit creation from the conclusion.`];
}
const added = (parts: string[]): string[] => parts.length ? [ADDED, ...parts] : [];
function fullText(job: Job): string {
  const also = gives(job), end = also.length ? `\n\n${job.makes.length ? 'In addition to delivering files, ' : 'No file or separate report is required. Please '}leave the page or window showing the final result open. State what you accomplished in the conclusion. ${also.includes('answer') ? 'Include the full requested answer with exact names and numbers from the evidence.' : ''}` : '';
  return `${job.text}${job.makes.length ? `\n\nSave outputs in the work folder with these exact names: ${job.makes.join('、')}` : ''}${end}\n\nCompletion criteria:\n${job.task.rules.map((r) => `- ${r}`).join('\n')}`;
}
function dataUrl(path: string): string { return `data:image/${path.endsWith('.webp') ? 'webp' : path.endsWith('.png') ? 'png' : 'jpeg'};base64,${readFileSync(path).toString('base64')}`; }
