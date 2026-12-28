import * as zh from './words-zh.ts';
import { initialCatalogs, editManual } from '../catalog.ts';
import { mkdirSync, readFileSync } from 'node:fs';
import { uptime } from 'node:os';
import { join } from 'node:path';
import type {
  Message, CallName, Calls, Computer, FileId, Question, Reply, Role, Scene, State, Task, TaskFile, Update, Usage,
} from '../../contract/index.ts';
import { demoZh } from './words-zh.ts';
import { textIn } from '../../text/index.ts';
import { words } from '../real/words.ts';
import { highest } from '../names.ts';
import * as sample from './recipes-en.ts';
import type { Backend } from '../backend.ts';
import { writeWhole } from '../../wire/whole.ts';
import { FLAGS, RECIPES, SPLIT, anything, setupFor, type Recipe, type RecipeName } from './recipes-zh.ts';
import { numberIn, splitUp, titleOf } from './words.ts';
import { blank, demoFor, scene as buildScene } from './scenes.ts';
import { look, tally } from './usage.ts';

export interface Run {
  recipe: Recipe;
  step: number;
  at: number;
  answered: boolean;
  line: string | null;
}
type Later = { left: number } & (
  | { what: 'think'; said: Calls['tell'] }
  | { what: 'booted'; computer: string }
  | { what: 'review'; task: string }
  | { what: 'key'; provider: string; good: boolean }
  | { what: 'online' });
export interface World { state: State; runs: Record<string, Run>; later: Later[]; ids: number }
interface Saved extends World { closed: boolean; bootedAt: number }

const TICK = 250;
const OK: Reply = { ok: true };
const no = (why: Exclude<Reply, { ok: true }>['why']): Reply => ({ ok: false, why });
const MOST = 16;

export class DemoBackend implements Backend {
  readonly media: string;
  onUpdate: (update: Update) => void = () => {};
  #world: World;
  readonly #speed: number;
  readonly #file: string;
  #timer: NodeJS.Timeout | null = null;
  #dirty = new Set<keyof State>();
  #unsaved = false;
  #last = Date.now();

  constructor({ data, media, scene, speed }: { data: string; media: string; scene?: Scene | undefined; speed: number }) {
    this.media = media;
    this.#speed = speed;
    this.#file = join(data, 'demo-state.json');
    mkdirSync(data, { recursive: true });
    this.#world = (scene ? null : this.#restore()) ?? this.#fresh(scene ?? 'run');
  }

  get state(): State { return this.#world.state; }
  get #language() { return this.state.settings.language; }
  get #en() { return this.#language === 'en'; }
  get #words() { return words(this.#language); }
  get #recipes() { return this.#en ? sample.samples : RECIPES; }

  run(): void {
    this.#last = Date.now();
    this.#timer = setInterval(() => {
      const now = Date.now();
      const passed = Math.min(now - this.#last, 1000);
      this.#last = now;
      if (this.#speed > 0) this.#advance((passed / 1000) * this.#speed);
      this.#flush();
      this.#save(false);
    }, TICK);
  }

  close(how: 'quit' | 'signal'): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#unsaved = true;
    this.#save(how === 'quit');
  }

  grant(_id: FileId): void {}
  save(): Reply { return no('demo'); }
  usage(only: string | null, part?: keyof Usage): Usage { return look(this.state, only, part); }

  call<K extends CallName>(name: K, args: Calls[K]): Reply {
    const does = Object.hasOwn(this.#does, name) ? (this.#does[name] as (a: Calls[K]) => Reply) : null;
    if (!does) return no('unknown');
    const reply = does(args);
    if (this.#speed === 0) this.#hurry();
    this.#flush();
    return reply;
  }

  readonly #does: { [K in CallName]: (args: Calls[K]) => Reply } = {
    tell: (said) => {
      const text = said.text.trim();
      if (!text) return no('not-now');
      const onto = said.task ? this.#task(said.task) : null;
      this.#talk({ from: 'user', text, to: said.to, files: said.files });
      if (onto?.state === 'asking' && onto.question?.kind === 'ask') return this.#answer(onto, text, false);
      this.state.thinking = true;
      this.#later({ left: 1.4, what: 'think', said: { ...said, text } });
      this.#touch('thinking');
      return OK;
    },
    answer: ({ task, text }) => {
      const t = this.#task(task);
      if (!t) return no('not-found');
      return this.#answer(t, text, true);
    },
    assign: ({ task, computer }) => {
      const t = this.#task(task);
      const c = computer ? this.#computer(computer) : null;
      if (!t) return no('not-found');
      if (computer && !c) return no('no-computer');
      if (t.state !== 'queued' || t.kind === 'setup') return no('not-now');
      t.computer = computer;
      const now = c?.task ? this.#task(c.task) : null;
      this.#say(this.#words.assigned(t.title, c && { computer: c.name, state: c.state === 'on' || c.state === 'failed' ? c.state : 'off', behind: now?.title ?? null, held: c.control === 'you' }, t.waitsFor?.name ?? null, !!this.state.trouble), t.id);
      this.#touch('tasks');
      return OK;
    },
    promote: ({ task }) => {
      const t = this.#task(task);
      if (!t) return no('not-found');
      if (t.state !== 'queued') return no('not-now');
      const { state } = this;
      state.tasks = [t, ...state.tasks.filter((x) => x !== t)];
      this.#say(this.#words.promoted(t.title, t.waitsFor?.name ?? null), t.id);
      this.#touch('tasks');
      return OK;
    },
    cancel: ({ task }) => {
      const t = this.#task(task);
      if (!t) return no('not-found');
      if (t.state === 'done') return no('not-now');
      const c = this.state.computers.find((x) => x.task === t.id);
      if (t.kind === 'setup' && c) { c.task = null; delete this.#world.runs[t.id]; return this.#does.remove({ computer: c.id }); }
      const { state } = this;
      state.tasks = state.tasks.filter((x) => x !== t);
      state.cancelled = [...state.cancelled ?? [], t];
      for (const x of state.tasks) if (x.waitsFor?.task === t.id) x.waitsFor = null;
      this.#settleTalk(t.id);
      if (c) this.#free(c);
      this.#say(this.#words.cancelled(t.title, c?.name ?? null), null, { folded: [t.id] });
      Object.assign(t, { state: 'cancelled', question: null, waitsFor: null, line: '', finishedAt: Date.now(), files: t.files.filter((f) => f.state === 'ready'), result: null });
      this.#touch('tasks', 'computers', 'cancelled');
      return OK;
    },
    retry: ({ task }) => {
      const gone = this.state.cancelled?.find((x) => x.id === task);
      if (gone) {
        const again = this.#world.runs[gone.id];
        if (again) Object.assign(again, { step: 0, at: 0, answered: false, line: null });
        Object.assign(gone, { state: 'queued', computer: null, finishedAt: null, steps: [] });
        this.state.cancelled = this.state.cancelled?.filter((x) => x !== gone) ?? [];
        this.state.tasks = [...this.state.tasks, gone];
        this.#say(demoZh.retry(gone.title), gone.id);
        this.#touch('tasks', 'cancelled');
        return OK;
      }
      const t = this.#task(task);
      if (!t) return no('not-found');
      const run = this.#world.runs[t.id];
      if (t.state !== 'asking' || !run) return no('not-now');
      Object.assign(run, { step: 0, at: 0, answered: false, line: null });
      t.question = null;
      t.state = 'working';
      this.#settleTalk(t.id);
      this.#say(this.#words.retry(t.title), t.id);
      this.#show(t);
      return OK;
    },
    takeOver: ({ computer }) => this.#control(computer, 'you'),
    handBack: ({ computer }) => {
      const reply = this.#control(computer, 'ai');
      const c = this.#computer(computer);
      if (reply.ok && c?.task) this.#say(this.#words.handBack, c.task);
      return reply;
    },
    pause: ({ computer }) => this.#control(computer, 'paused'),
    resume: ({ computer }) => this.#control(computer, 'ai'),
    createComputers: ({ name, flag, count, spec, image }) => {
      const { computers, memory } = this.state;
      if (!name.trim() || count < 1) return no('not-now');
      if (computers.length + count > MOST) return no('too-many');
      if (count * spec.memory > memory.total - memory.others - this.#inUse()) return no('no-memory');
      for (let k = 0; k < count; k++) {
        const free = FLAGS.filter((f) => !computers.some((c) => c.flag === f));
        const c: Computer = {
          id: this.#id('pc'), name: this.#nextName(name.trim(), k), flag: k === 0 ? flag : (free[0] ?? flag),
          own: image !== null, spec, state: 'starting', download: null, why: null, control: 'ai', task: null, clock: null, screen: null,
        };
        computers.push(c);
        if (image) this.#setup(c);
        else this.#later({ left: 3.5 + k * 1.2, what: 'booted', computer: c.id });
      }
      this.#touch('computers', 'tasks');
      return OK;
    },
    start: ({ computer }) => {
      const c = this.#computer(computer);
      if (!c) return no('no-computer');
      if (c.state !== 'off' && c.state !== 'failed') return no('not-now');
      const { memory } = this.state;
      if (c.spec.memory > memory.total - memory.others - this.#inUse()) return no('no-memory');
      Object.assign(c, { state: 'starting', why: null, screen: null });
      this.#later({ left: 3.5, what: 'booted', computer });
      this.#touch('computers');
      return OK;
    },
    shutDown: ({ computer }) => {
      const c = this.#computer(computer);
      if (!c) return no('no-computer');
      const t = c.task ? this.#task(c.task) : null;
      if (t && t.kind !== 'setup') return no('not-now');
      if (t) {
        t.state = 'queued';
        this.#world.runs[t.id] = start(setupFor(c.name, this.#language));
        this.#show(t);
      }
      Object.assign(c, { state: 'off', task: null, clock: null, screen: null, control: 'ai' });
      this.#touch('computers', 'tasks');
      return OK;
    },
    remove: ({ computer }) => {
      const c = this.#computer(computer);
      if (!c) return no('no-computer');
      if (c.task) return no('not-now');
      const { state } = this;
      state.computers = state.computers.filter((x) => x !== c);
      state.tasks = state.tasks.filter((t) => !(t.kind === 'setup' && t.computer === computer));
      for (const t of state.tasks) if (t.computer === computer && t.state === 'queued') t.computer = null;
      this.#say(this.#words.removed(c.name));
      this.#touch('computers', 'tasks');
      return OK;
    },
    setKey: ({ provider, key }) => {
      const p = this.state.providers.find((x) => x.id === provider);
      if (!p) return no('no-provider');
      const plain = key.trim();
      p.key = mask(plain);
      p.state = 'checking';
      this.#later({ left: 1, what: 'key', provider, good: plain.length >= 8 && !/bad/i.test(plain) });
      this.#touch('providers');
      return OK;
    },
    refreshModels: () => OK,
    addModel: (args: Calls['addModel']) => { this.#touch('catalogs'); return editManual(this.state, args); },
    removeModel: (args: Calls['removeModel']) => { this.#touch('catalogs'); return editManual(this.state, args); },
    setModel: ({ role, model }: { role: Role; model: string }) => {
      const item = Object.values(this.state.catalogs).flatMap(c => c.models).find(m => m.id === model);
      if (!item && !this.state.choices[role]?.some((m) => m.id === model)) return no('no-model');
      if (item) { item.probe = 'pixels'; this.#touch('catalogs'); }
      this.state.models = { ...this.state.models, [role]: model };
      this.#touch('models');
      return OK;
    },
    setSettings: (some) => {
      const { language, theme, autoUpdate } = { ...this.state.settings, ...some };
      if (language !== 'zh' && language !== 'en') return no('not-now');
      if (language !== this.#language && this.state.demo) {
        this.state.demo = demoFor(this.state.demo.scene, language);
        this.#touch('demo', 'computers', 'tasks');
      }
      this.state.settings = { language, theme, autoUpdate };
      this.#touch('settings');
      return OK;
    },
    measure: () => OK,
    checkAgain: () => {
      if (this.state.trouble?.kind === 'offline') this.#later({ left: 1.2, what: 'online' });
      return OK;
    },
    demo: (want) => {
      if ('advance' in want) { this.#advance(Math.min(Math.max(want.advance, 0), 3600)); return OK; }
      const { settings } = this.state;
      this.#world = this.#fresh(want.scene, settings.language);
      this.state.settings = settings;
      this.#touch(...(Object.keys(this.state) as (keyof State)[]));
      return OK;
    },
  };

  #answer(t: Task, text: string, log: boolean): Reply {
    const run = this.#world.runs[t.id];
    if (t.state !== 'asking' || t.question?.kind !== 'ask' || !run) return no('not-now');
    if (log) this.#talk({ from: 'user', text, to: null });
    const answer = this.state.talk.at(-1);
    if (answer?.from === 'user') answer.answerFor = t.id;
    const [yes, not] = t.question.options;
    run.answered = true;
    if (run.recipe.ends === 'web' && this.#en) run.recipe = { ...run.recipe, answer: sample.lunch(text === yes) };
    run.line = this.#en ? (text === yes ? 'Compare all three and note the deposit' : text === not ? 'Compare the other two' : text) : text === yes ? demoZh.compareAll : text === not ? demoZh.compareTwo : demoZh.follow(text);
    t.question = null;
    t.state = 'working';
    this.#toEnd(t);
    this.#settleTalk(t.id);
    this.#say(this.#en ? (text === yes ? 'I’ll include Harvest Kitchen and note the deposit.' : text === not ? 'I’ll leave Harvest Kitchen out and compare the other two.' : this.#words.answered) : text === yes ? demoZh.include : text === not ? demoZh.exclude : demoZh.agreed, t.id);
    const c = this.state.computers.find((x) => x.task === t.id);
    if (c) this.#clock(c);
    this.#show(t);
    return OK;
  }

  #toEnd(t: Task): void { this.state.tasks = [...this.state.tasks.filter((x) => x !== t), t]; }

  #control(id: string, control: Computer['control']): Reply {
    const c = this.#computer(id);
    if (!c) return no('no-computer');
    if (c.state !== 'on' && !(c.state === 'starting' && c.screen)) return no('not-now');
    c.control = control;
    this.#clock(c);
    this.#touch('computers');
    return OK;
  }

  #think({ text, to, task, files }: Calls['tell']): void {
    this.state.thinking = false;
    this.#touch('thinking');
    const { computers, memory } = this.state;

    const wanted = zh.createComputer.test(text) ? numberIn(text) : 0;
    if (wanted && !to) {
      const room = Math.floor((memory.total - memory.others - this.#inUse()) / 4);
      const reply = this.#does.createComputers({
        name: textIn(this.#language).create.office(highest(computers.map(c => c.name)) + 1), flag: FLAGS.find((f) => !computers.some((c) => c.flag === f)) ?? 'teal',
        count: wanted, spec: { cores: 2, memory: 3, disk: 40, apps: ['LibreOffice', 'Chromium'] }, image: null,
      });
      if (this.#en) this.#say(reply.ok ? `I’ll set up ${wanted} office ${wanted === 1 ? 'computer' : 'computers'}.`
        : room > 0 ? `There’s room for ${Math.min(room, MOST - computers.length)} more. How many should I create?` : 'Not enough memory. Shut down a computer first.');
      else this.#say(reply.ok ? demoZh.create(wanted)
        : room > 0 ? demoZh.limit(wanted, Math.min(room, MOST - computers.length)) : demoZh.memory);
      return;
    }

    const c = to ? this.#computer(to) : null;
    const now = c?.task ? this.#task(c.task) : null;
    const seen = task ? this.#task(task) : null;
    const about = seen && seen.state === 'working' ? seen : now;
    if (about && about.kind === 'work' && c && !zh.followUp.test(text)) {
      const run = this.#world.runs[about.id];
      if (run) run.line = this.#en ? text : demoZh.follow(text);
      this.#show(about);
      this.#say(this.#words.told(c.name), about.id);
      return;
    }

    if ((text === sample.request || zh.visitorRequest.test(text)) && !to) {
      const names = this.#add('names');
      const rest = (['plan', 'buy', 'food'] as const).map((r) => this.#add(r));
      for (const t of rest) t.waitsFor = { task: names.id, name: names.title };
      this.#say(this.#en ? sample.split : SPLIT, null, { cards: [names.id, ...rest.map(t => t.id)] });
      return;
    }

    const known = (piece: string): RecipeName | null => zh.english.test(piece) ? 'english' : zh.parking.test(piece) ? 'park' : zh.welcome.test(piece) ? 'welcome'
      : zh.seating.test(piece) ? 'seats' : zh.split.test(piece) ? 'split' : null;
    const made = splitUp(text).map((piece) => {
      const recipe = known(piece);
      return recipe ? this.#add(recipe) : this.#add(anything(titleOf(piece), files.length ? piece + this.#words.attached(files.map(f => f.name)) : piece, this.#en));
    });
    const plan = this.state.tasks.find((t) => t.title === this.#recipes.plan.title && t.state !== 'done');
    for (const t of made) {
      if (t.title === this.#recipes.seats.title && plan) t.waitsFor = { task: plan.id, name: plan.title };
      if (c) t.computer = c.id;
    }
    const first = made[0];
    if (!first) return;
    if (c) this.#say(this.#words.assigned(first.title, c && { computer: c.name, state: c.state === 'on' || c.state === 'failed' ? c.state : 'off', behind: now?.title ?? null, held: c.control === 'you' }, first.waitsFor?.name ?? null, !!this.state.trouble), first.id);
    else if (made.length > 1) this.#say(this.#en ? `I’ll assign ${made.length} tasks as computers free up.` : demoZh.split(made.length));
    else this.#say(this.#words.queue(1, computers.filter(x => x.state === 'on' && !x.task).length), first.id);
    const report = this.state.talk.at(-1);
    if (report) { report.cards = made.map(t => t.id); if (!c) report.skip = report.text.length; }
  }

  #add(what: RecipeName | Recipe): Task {
    const recipe: Recipe = typeof what === 'string' ? this.#recipes[what] : what;
    const t = newTask(this.#id('t'), recipe);
    this.#world.runs[t.id] = start(recipe);
    this.state.tasks.push(t);
    this.#show(t);
    return t;
  }

  #setup(c: Computer): void {
    const t = this.#add(setupFor(c.name, this.#language));
    t.kind = 'setup';
    t.computer = c.id;
    t.state = 'working';
    c.task = t.id;
    this.#clock(c);
    this.#show(t);
  }

  #advance(secs: number): void {
    for (let left = secs; left > 0; left -= 1) this.#step(Math.min(left, 1));
  }

  #step(dt: number): void {
    const { state } = this;
    for (const l of [...this.#world.later]) { l.left -= dt; if (l.left <= 0) this.#happen(l); }
    for (const c of state.computers) {
      if (c.state === 'downloading' && c.download) {
        c.download.done = Math.min(c.download.total, c.download.done + dt * 0.06);
        if (c.download.done >= c.download.total) { c.state = 'starting'; c.download = null; this.#later({ left: 3.5, what: 'booted', computer: c.id }); }
        this.#touch('computers');
      }
      if (state.trouble || c.control !== 'ai') continue;
      const t = c.task ? this.#task(c.task) : null;
      if (!t) { if (c.state === 'on') this.#next(c); continue; }
      const run = this.#world.runs[t.id];
      const at = run?.recipe.steps[run.step];
      if (t.state !== 'working' || !run || !at) continue;
      if (this.#speed === 0 && c.clock) { c.clock.spent += dt * 1000; this.#touch('computers'); }
      run.at += dt;
      const { setup } = textIn(this.#language);
      if (t.kind === 'setup' && run.step === Object.keys(setup.steps).indexOf('install') && run.at < at.secs) {
        const total = 324_000_000;
        const done = Math.floor(total * run.at / at.secs);
        const amount = setup.bytes({ done, total });
        t.line = setup.downloading(amount);
        Object.assign(t.steps[run.step]!, { text: setup.installing, note: amount });
        this.#touch('tasks');
      }
      if (at.ask && !run.answered && run.at >= at.secs / 3) this.#ask(t, { kind: 'ask', ...at.ask });
      else if (run.at >= at.secs) this.#passStep(c, t, run);
    }
  }

  #passStep(c: Computer, t: Task, run: Run): void {
    Object.assign(run, { step: run.step + 1, at: 0, answered: false, line: null });
    if (run.step >= run.recipe.steps.length) {
      if (t.kind === 'setup') { this.#ready(c, t); return; }
      run.line = this.#words.lines.saving;
      this.#later({ left: 3, what: 'review', task: t.id });
    }
    this.#show(t);
    this.#picture(c);
  }

  #ready(c: Computer, t: Task): void {
    c.state = 'on';
    this.state.tasks = this.state.tasks.filter((x) => x !== t);
    delete this.#world.runs[t.id];
    this.#free(c);
    this.#say(textIn(this.#language).setup.ready(c.name));
    this.#touch('tasks', 'computers');
  }

  #next(c: Computer): void {
    const { tasks } = this.state;
    const can = (t: Task) => t.state === 'queued' && (t.computer === c.id || t.computer === null) && !t.waitsFor;
    const t = tasks.find((x) => can(x) && x.kind === 'setup' && x.computer === c.id) ?? tasks.find((x) => can(x) && x.kind === 'work');
    if (!t) return;
    t.state = 'working';
    this.#toEnd(t);
    t.computer = c.id;
    c.task = t.id;
    c.clock = { spent: 0, since: null };
    this.#clock(c);
    this.#show(t);
    this.#picture(c);
    this.#touch('computers');
  }

  #happen(l: Later): void {
    this.#world.later = this.#world.later.filter((x) => x !== l);
    const { state } = this;
    if (l.what === 'think') this.#think(l.said);
    if (l.what === 'online') { state.trouble = null; this.#allClocks(); this.#say(this.#words.online); this.#touch('trouble'); }
    if (l.what === 'key') {
      const p = state.providers.find((x) => x.id === l.provider);
      if (p) p.state = l.good ? 'ok' : 'bad';
      if (l.good && state.trouble?.kind === 'key' && state.trouble.provider === l.provider) { state.trouble = null; this.#allClocks(); this.#say(this.#words.keyGood); }
      this.#touch('providers', 'trouble');
    }
    if (l.what === 'booted') {
      const c = this.#computer(l.computer);
      if (!c || c.state !== 'starting' || c.task && this.#task(c.task)?.kind === 'setup') return;
      c.state = 'on';
      this.#clock(c);
      this.#picture(c);
      const had = c.task;
      if (!had && !state.trouble) this.#next(c);
      const t = c.task && c.task !== had ? this.#task(c.task) : null;
      if (t && t.kind === 'work') this.#say(this.#en ? `${c.name} is ready. I’ll start “${t.title}”.` : demoZh.ready(c.name, t.title), t.id);
      this.#touch('computers');
    }
    if (l.what === 'review') {
      const t = this.#task(l.task);
      const run = t && this.#world.runs[t.id];
      if (!t || !run) return;
      const c = state.computers.find((x) => x.task === t.id);
      finish(t, run.recipe, c?.flag ?? 'teal', Date.now());
      for (const x of state.tasks) if (x.waitsFor?.task === t.id) x.waitsFor = null;
      delete this.#world.runs[t.id];
      const left = state.tasks.filter((x) => x.state !== 'done').length;
      const all = state.tasks.length;
      this.#say(left === 0 && all > 1 ? this.#words.finishedAll(all) : this.#words.finished(t.title, t.files.map(f => f.name), 0), left === 0 ? null : t.id, { folded: [t.id] });
      if (c) { this.#free(c); if (c.control === 'ai' && !state.trouble) this.#next(c); }
      this.#touch('tasks', 'computers');
    }
  }

  #ask(t: Task, question: Question): void {
    t.state = 'asking';
    t.question = question;
    const c = this.state.computers.find((x) => x.task === t.id);
    if (c) this.#clock(c);
    this.#show(t);
    this.#talk({ from: 'boss', text: this.#words.question(t.title) + question.text, asks: t.id });
    this.state.headline = { text: this.#words.question(t.title).trimEnd(), about: t.id };
    this.#touch('headline', 'computers');
  }

  #task(id: string): Task | null { return this.state.tasks.find((t) => t.id === id) ?? null; }
  #computer(id: string): Computer | null { return this.state.computers.find((c) => c.id === id) ?? null; }
  #id(kind: string): string { this.#world.ids += 1; return `${kind}-${this.#world.ids}`; }
  #inUse(): number { return this.state.computers.reduce((sum, c) => sum + (c.state === 'off' || c.state === 'failed' ? 0 : c.spec.memory), 0); }
  #nextName(name: string, k: number): string {
    if (k === 0) return name;
    const m = /^(.*?)(\d+)$/.exec(name);
    return m ? `${m[1]}${Number(m[2]) + k}` : `${name} ${k + 1}`;
  }
  #later(l: Later): void { this.#world.later.push(l); }
  #hurry(): void {
    for (let round = 0; round < 5; round++) {
      const soon = this.#world.later.filter((l) => l.what !== 'review');
      if (!soon.length) return;
      for (const l of soon) this.#happen(l);
    }
  }
  #talk(m: Pick<Message, 'from' | 'text'> & Partial<Message>): void {
    this.state.talk.push({ id: this.#id('m'), at: Date.now(), to: null, asks: null, ...m, ...(m.asks ? { questionFor: m.asks } : {}) });
    if (this.state.talk.length > 2000) this.state.talk.splice(0, 100);
    this.#touch('talk');
  }
  #settleTalk(task: string): void { for (const m of this.state.talk) if (m.asks === task) m.asks = null; this.#touch('talk'); }
  #say(text: string, about: string | null = null, more: Partial<Message> = {}): void {
    this.state.headline = { text, about };
    this.#talk({ from: 'boss', text, ...more });
    this.#touch('headline');
  }
  #free(c: Computer): void {
    c.task = null; c.clock = null; c.control = 'ai';
    this.#picture(c);
  }
  #clock(c: Computer): void {
    const t = c.task ? this.#task(c.task) : null;
    if (!t) { c.clock = null; return; }
    const now = Date.now();
    const spent = c.clock ? c.clock.spent + (c.clock.since === null ? 0 : now - c.clock.since) : 0;
    const going = this.#speed > 0 && !this.state.trouble && t.state === 'working' && c.control === 'ai';
    c.clock = { spent, since: going ? now : null };
    this.#touch('computers');
  }
  #allClocks(): void { for (const c of this.state.computers) this.#clock(c); }
  #picture(c: Computer): void {
    if (c.state !== 'on') return;
    const run = c.task ? this.#world.runs[c.task] : null;
    const step = run?.recipe.steps[Math.min(run.step, run.recipe.steps.length - 1)];
    c.screen = { kind: c.screen?.kind === 'moving' ? 'moving' : 'still', picture: picture(c, step?.shot ?? 'idle') };
    this.#touch('computers');
  }
  #show(t: Task): void {
    const run = this.#world.runs[t.id];
    if (run) present(t, run);
    this.#touch('tasks');
  }
  #touch(...keys: (keyof State)[]): void { for (const k of keys) this.#dirty.add(k); }
  #flush(): void {
    if (!this.#dirty.size) return;
    this.#mark(this.#world);
    if (['tasks', 'cancelled', 'computers', 'providers'].some((k) => this.#dirty.has(k as keyof State))) { tally(this.state); this.#touch('usage', 'spent'); }
    const update: Record<string, unknown> = {};
    for (const k of this.#dirty) update[k] = this.state[k];
    this.#dirty.clear();
    this.#unsaved = true;
    this.onUpdate(update as Update);
  }

  #fresh(name: Scene, language?: State['settings']['language']): World {
    const world = blank(name, language);
    buildScene(world, name, this.#speed === 0);
    tally(world.state);
    for (const c of world.state.computers) {
      if (c.clock && c.clock.since === null && this.#speed > 0) {
        const t = world.state.tasks.find((x) => x.id === c.task);
        if (t?.state === 'working' && c.control === 'ai' && !world.state.trouble) c.clock.since = Date.now();
      }
      if (c.state === 'starting' && !c.screen) world.later.push({ left: 3.5, what: 'booted', computer: c.id });
    }
    this.#mark(world);
    return world;
  }

  #mark({ state, runs }: World): void {
    // Resolve saved previews as well as live screens when the language changes.
    const en = state.settings.language === 'en';
    const media = (path: string) => (en ? 'en/' : '') + path.replace(/^en\//, '');
    for (const { screen, task } of state.computers) {
      if (!screen || !('picture' in screen)) continue;
      const preview = task && runs[task]?.recipe.preview;
      const sheet = en && preview === 'names' ? 'guests' : en && preview === 'split' ? 'suppliers' : 'calc';
      screen.picture = media(screen.picture).replace(/\/(calc|guests|suppliers)\.webp$/, `/${sheet}.webp`);
    }
    for (const t of state.tasks) {
      if (t.result) {
        t.result.plain = true;
        t.result.preview = media(t.result.preview);
        if (t.result.screen) t.result.screen = media(t.result.screen);
      }
      const run = runs[t.id];
      t.redoes = !!run && !run.recipe.steps.slice(0, run.step + 1).some((s) => s.sends) && state.computers.some((c) => c.state === 'on' && c.task === t.id);
    }
  }

  #save(closed: boolean): void {
    if (!this.#unsaved) return;
    this.#unsaved = false;
    const saved: Saved = { ...this.#world, closed, bootedAt: bootedAt() };
    writeWhole(this.#file, JSON.stringify(saved));
  }

  #restore(): World | null {
    let saved: Saved;
    try { saved = JSON.parse(readFileSync(this.#file, 'utf8')) as Saved; } catch { return null; }
    const { state, runs, later, ids, closed } = saved;
    state.catalogs ??= initialCatalogs();
    // Older demos stored a checklist on each task.
    for (const task of state.tasks) task.rules = [];
    const world: World = { state, runs, later, ids };
    this.#world = world;
    const gone = closed || Math.abs(saved.bootedAt - bootedAt()) > 60_000;
    for (const c of state.computers) {
      if (!gone) { if (c.clock) c.clock = { spent: c.clock.spent, since: null }; this.#clock(c); continue; }
      if (c.state !== 'on') continue;
      const t = state.tasks.find((x) => x.id === c.task);
      Object.assign(c, { state: 'starting', screen: null, control: 'ai' });
      world.later.push({ left: 3.5, what: 'booted', computer: c.id });
      const run = t && runs[t.id];
      if (!t || !run) continue;
      const sent = run.recipe.steps.slice(0, run.step + 1).find((s) => s.sends)?.sends;
      world.later = world.later.filter((l) => !(l.what === 'review' && l.task === t.id));
      runs[t.id] = start(run.recipe);
      t.redo = 'restarted';
      if (sent) { t.state = 'asking'; t.question = { kind: 'again', text: sent, options: [] }; }
      else { t.state = 'queued'; t.question = null; c.task = null; state.tasks = [t, ...state.tasks.filter((x) => x !== t)]; }
      for (const m of state.talk) if (m.asks === t.id) m.asks = null;
      c.clock = null;
      present(t, start(run.recipe));
    }
    if (gone) state.headline = null;
    this.#mark(world);
    tally(state);
    this.#dirty.clear();
    return world;
  }
}

const bootedAt = (): number => Date.now() - uptime() * 1000;
const mask = (key: string): string => key.length <= 8 ? '…' : `${/^(sk-or-v1-|sk-ant-|sk-|[^-]{0,4})/.exec(key)?.[0] ?? ''}…${key.slice(-4)}`;

export const start = (recipe: Recipe): Run => ({ recipe, step: 0, at: 0, answered: false, line: null });
export const picture = (c: Computer, shot: string): string => `screens/${c.own ? 'own' : c.flag}/${shot}.webp`;

export function newTask(id: string, recipe: Recipe): Task {
  return {
    id, title: recipe.title, brief: recipe.brief, state: 'queued', kind: 'work', computer: null, waitsFor: null, line: '',
    steps: [], files: [], leaves: recipe.makes ? ['file'] : [recipe.answer ? 'answer' : 'deed'], rules: [], question: null, redo: null, finishedAt: null, result: null,
  };
}

export function finish(t: Task, recipe: Recipe, flag: Computer['flag'], at: number): void {
  present(t, { ...start(recipe), step: recipe.steps.length });
  t.state = 'done';
  t.redo = null;
  t.finishedAt = at;
  t.files = recipe.makes ? [{ id: `${t.id}-out`, ...recipe.makes, state: 'ready' }] : [];
  const screen = recipe.ends && `screens/${flag}/${recipe.ends}.webp`;
  t.result = { plain: true, summary: recipe.summary, preview: screen ?? `pages/${recipe.preview}.webp`, look: recipe.look, flag, ...(screen ? { screen } : {}), ...(recipe.answer ? { answer: recipe.answer } : {}) };
}

export function present(t: Task, run: Run): void {
  const { recipe, step } = run;
  t.steps = recipe.steps.flatMap((s, i): Task['steps'] => {
    if (i > step) return [{ text: s.text, state: 'todo', note: null }];
    if (i < step) return [{ text: s.text, state: 'done', note: t.kind === 'setup' ? s.note ?? null : null }];
    if (t.state === 'asking') return [{ text: s.text, state: 'asking', note: t.question?.text ?? null }];
    return [{ text: s.text, state: t.state === 'queued' ? 'todo' : 'doing', note: run.line ?? s.note ?? null }];
  });
  const at = recipe.steps[step];
  t.line = run.line ?? at?.line ?? at?.text ?? '';
  const made: TaskFile[] = recipe.makes && (step > 0 || at?.shot !== 'idle')
    ? [{ id: `${t.id}-out`, ...recipe.makes, state: t.state === 'asking' ? 'unfinished' : 'writing' }] : [];
  t.files = [...made, ...(recipe.uses ?? []).map((f, i): TaskFile => ({ id: `${t.id}-in-${i}`, ...f, state: 'ready' }))];
}

