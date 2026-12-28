import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import type { HandsEvent, HandsQuestion, Job, JobState, Page } from '../../src/backend/hands/index.ts';
import type { Machine } from '../../src/backend/machines/index.ts';
import { answer as script, type Asked } from './model.ts';
import { deeds, type Deed } from './deeds.ts';
import { isDocx, textOf } from './docx.ts';

type Body<T> = T extends unknown ? Omit<T, 'seq' | 'at' | 'job'> : never;
interface Vm extends Machine { memory: number; seq: number; events: HandsEvent[]; job: Working | null; before: Working | null; listeners: Set<ServerResponse>; keep: string }
interface Working { order: Job; using: string; token: string; state: JobState; deeds: Deed[]; step: number; question: HandsQuestion | null; hints: string[]; noted?: boolean; acting?: Promise<void>; waiting: ((x: unknown) => void) | null; gone: boolean; wake: (() => void) | null }

class Bad extends Error { readonly kind: string; readonly why: string; constructor(kind: string, why: string) { super(why); this.kind = kind; this.why = why; } }
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

export interface World {
  url: string;
  log: string[];
  machines: Map<string, Vm>;
  total: number;
  others: number;
  used: number | null;
  secrets: Map<string, string>;
  speed: number;
  measuring: number;
  settle: number;
  giving: number;
  answering: number;
  deaf: boolean;
  think: number;
  reason: string | null;
  question: string | null;
  judge: number;
  closing: number;
  showing: boolean;
  provider: 'ok' | 'bad' | 'offline';
  failBoot: Set<string>;
  onImported?: () => void | false;
  failRemove?: boolean;
  users: string[];
  asked: Asked[];
  page: Page | null;
  shots: Record<string, Buffer>;
  elsewhere: { name: string; size: number; changed?: number }[];
  onlyWork: boolean;
  oldTidy: boolean;
  picture: Buffer;
  breakMachine(id: string, how: 'off' | 'failed' | 'cut'): void;
  drop(): void;
  close(): void;
}

export async function world(folder: string, port = 0): Promise<World> {
  mkdirSync(folder, { recursive: true });
  const vms = new Map<string, Vm>();
  const watchers = new Set<ServerResponse>();
  let boots = 0, relay = 0;
  const w: World = {
    picture: Buffer.from(PNG, 'base64'), page: null, shots: {}, elsewhere: [], onlyWork: false, oldTidy: false, url: '', log: [], machines: vms, total: 32, others: 9, used: 2.1, secrets: new Map(), speed: 15, measuring: 0, settle: 20, giving: 0, answering: 0, deaf: false, think: 0, judge: 0, closing: 20, reason: null, question: null, showing: false, provider: 'ok', failBoot: new Set(), users: ['office'], asked: [],
    breakMachine(id, how) { const vm = vms.get(id); if (!vm) return; down(vm, how === 'cut' ? 'off' : how); if (how === 'cut') cut(vm); },
    drop() { for (const r of watchers) r.destroy(); for (const vm of vms.values()) for (const r of vm.listeners) r.destroy(); },
    close() { for (const vm of vms.values()) if (vm.job) vm.job.gone = true; server.close(); server.closeAllConnections(); },
  };
  const rest = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
  const seen = ({ id, state, why, agent, pid, setup, imported, spec }: Vm): Machine => ({ id, state, why, agent, pid, ...(spec ? { spec } : {}), ...(imported !== undefined && { own: true, imported }), ...(setup ? { setup } : {}) });
  const tell = (vm: Vm) => { for (const r of watchers) r.write(JSON.stringify(seen(vm)) + '\n'); };
  const shutting = new Map<string, Promise<void>>();
  const down = (vm: Vm, how: 'off' | 'failed') => {
    if (vm.job) { vm.job.gone = true; vm.job.wake?.(); }
    Object.assign(vm, { state: how, agent: null, pid: null, why: how === 'failed' ? 'unknown' : null });
    for (const r of vm.listeners) r.destroy();
    tell(vm);
  };
  const cut = (vm: Vm) => {
    vm.events.splice(-14);
    vm.seq = vm.events.at(-1)?.seq ?? 0;
    if (!vm.job || vm.events.some((e) => e.job === vm.job?.order.id)) return;
    for (const f of vm.job.order.files) writeFileSync(join(work(vm), f), '');
    vm.job = vm.before;
  };
  const over = (s: JobState) => ['done', 'failed', 'stopped'].includes(s);
  const wakeUp = (vm: Vm) => {
    if (!vm.job || over(vm.job.state)) return;
    vm.job = { ...vm.job, gone: false, waiting: null, wake: null };
    state(vm, vm.job, 'needs-token');
  };
  const emit = (vm: Vm, body: Body<HandsEvent>, id = vm.job?.order.id ?? '') => {
    const e = { ...body, seq: ++vm.seq, at: Date.now(), job: id } as HandsEvent;
    vm.events.push(e);
    for (const r of vm.listeners) r.write(JSON.stringify(e) + '\n');
  };
  const state = (vm: Vm, j: Working, s: JobState, more: object = {}) => { j.state = s; emit(vm, { type: 'state', state: s, ...more } as Body<HandsEvent>, j.order.id); };
  const work = (vm: Vm) => join(vm.keep, 'work');
  const away = (vm: Vm) => join(vm.keep, 'away');
  const seenAt = (dir: string, name: string) => { const { size, mtimeMs } = statSync(join(dir, name)); return { name, size, changed: mtimeMs / 1000 }; };
  let last = 0;
  const stamp = () => (last = Math.max(Date.now() / 1000, last + 0.01));
  const listed = (dir: string): string[] => existsSync(dir) ? readdirSync(dir).flatMap((at) => readdirSync(join(dir, at)).map((n) => `${at}/${n}`)) : [];
  const had = (vm: Vm) => (name: string) => readFileSync(join(work(vm), name));

  const asks = async (j: Working): Promise<string | null> => {
    while (!j.gone) {
      const status = await fetch(`http://127.0.0.1:${relay}/v1/models`, { headers: { authorization: `Bearer ${j.using}` } }).then((r) => r.status, () => 0);
      if (status) return status === 200 ? null : `model_http_${status}`;
      await rest(20);
    }
    return null;
  };
  async function run(vm: Vm, j: Working): Promise<void> {
    const plan = () => (j.deeds[j.step] ?? j.deeds.at(-1))?.unplanned || emit(vm, { type: 'plan', steps: j.deeds.map((d, k) => ({ id: String(k), text: d.text, state: k < j.step ? 'done' : k === j.step ? 'doing' : 'todo' })) }, j.order.id);
    const free = async () => { while (!j.gone && (j.state !== 'working' || w.speed === 0)) await Promise.race([rest(20), new Promise<void>((ok) => { j.wake = ok; })]); };
    state(vm, j, 'working');
    plan();
    for (; j.step < j.deeds.length; ) {
      const d = j.deeds[j.step] as Deed;
      await rest(Math.max(w.speed, 1));
      await free();
      if (j.gone) return;
      const step = Promise.withResolvers<void>();
      j.acting = step.promise;
      const refused = await asks(j);
      if (!refused && !j.gone) {
        for (let k = 0; k < (d.acts ?? 1); k++) emit(vm, { type: 'action', n: j.step + 1, text: d.acts ? 'Click' : d.text }, j.order.id);
        if (d.more) emit(vm, { type: 'did', more: d.more }, j.order.id);
        if (d.acts) await rest(w.speed);
      }
      step.resolve();
      if (j.gone) return;
      if (refused) { state(vm, j, 'failed', { why: 'model', detail: refused }); return; }
      if (d.ask) {
        const question: HandsQuestion = { id: `q${vm.seq}`, danger: null, ...d.ask, ...(w.question === null ? {} : { text: w.question }) };
        j.question = question;
        const got = new Promise((ok) => { j.waiting = ok; });
        if (j.state === 'working') state(vm, j, 'asking', { question });
        const said = await got;
        if (j.gone) return;
        j.question = j.waiting = null;
        if (said !== null) { j.hints.push(JSON.stringify(said)); state(vm, j, 'working'); }
      }
      if (d.page) w.page = d.page(w.page);
      if (d.shot) emit(vm, { type: 'shot', name: d.shot }, j.order.id);
      if (d.submits) { w.log.push(`submit ${j.order.id} ${d.submits}`); emit(vm, { type: 'submitted', what: d.submits }, j.order.id); }
      if (d.fails) { state(vm, j, 'failed', w.reason === null ? d.fails : { ...d.fails, detail: w.reason }); return; }
      if (d.makes) for (const [name, text] of Object.entries(d.makes(j.order, j.hints, had(vm)))) { const to = join(name.includes('/') ? away(vm) : work(vm), name); mkdirSync(dirname(to), { recursive: true }); writeFileSync(to, text); const when = stamp(); utimesSync(to, when, when); }
      await free();
      if (j.gone) return;
      if (d.replans) { j.deeds = d.replans; j.step = 0; } else j.step += 1;
      plan();
      if (d.ends) { state(vm, j, 'done', { summary: d.says ?? 'Done' }); return; }
    }
    state(vm, j, 'done', { summary: j.deeds.at(-1)?.says ?? 'Done' });
  }

  const on = (agent: { token: string }): Vm => { for (const vm of vms.values()) if (vm.agent?.token === agent.token) return vm; throw new Bad('hands', 'offline'); };
  const doing = (agent: { token: string }, id: string): [Vm, Working] => { const vm = on(agent); if (vm.job?.order.id !== id || ['done', 'failed', 'stopped'].includes(vm.job.state)) throw new Bad('hands', 'not-now'); return [vm, vm.job]; };
  const settles = async (vm: Vm, j: Working): Promise<void> => {
    if (w.showing) { j.gone = true; j.wake?.(); j.state = 'done'; for (const d of j.deeds) for (const [name, text] of Object.entries(d.makes?.(j.order, j.hints, had(vm)) ?? {})) writeFileSync(join(work(vm), name), text); setTimeout(() => { state(vm, j, 'done', { summary: 'Done' }); }, 60); throw new Bad('hands', 'not-now'); }
    state(vm, j, 'pausing');
    await rest(w.settle);
    await j.acting;
    if (j.gone) throw new Bad('hands', 'offline');
    if (over(j.state)) throw new Bad('hands', 'not-now');
  };
  const goOn = (vm: Vm, j: Working, touched: boolean) => {
    if (j.question && !touched && !j.noted) return state(vm, j, 'asking', { question: j.question });
    j.noted = false;
    j.waiting?.(null);
    state(vm, j, 'working');
    j.wake?.();
  };
  const at = (id: string): Vm => { const vm = vms.get(id); if (!vm) throw new Bad('machine', 'unknown'); return vm; };

  const does: Record<string, (...a: never[]) => unknown> = {
    connect: (to: { relay: number }) => { relay = to.relay; return [...vms.values()].map(seen); },
    memory: async () => { await rest(w.measuring); return ({ total: w.total, free: w.total - w.others - [...vms.values()].reduce((n, v) => n + (v.state === 'on' || v.state === 'starting' ? v.memory : 0), 0) }); },
    load: (only: string | null) => ({ cpu: 34, disk: { name: 'C', total: 476, free: 211 }, machines: [...vms.values()].filter((v) => only === null || v.id === only).map((v) => ({ id: v.id, cpu: v.state === 'on' ? 6 : null, used: v.state === 'on' ? w.used : null, disk: 3.1 })) }),
    create: async ({ id, spec, image }: { id: string; spec: NonNullable<Machine['spec']>; image: string | null }) => {
      if (vms.has(id)) return;
      const keep = join(folder, 'vm', id);
      mkdirSync(join(keep, 'work'), { recursive: true });
      vms.set(id, { id, spec, state: 'off', why: null, agent: null, pid: null, memory: spec.memory, seq: 0, events: [], job: null, before: null, listeners: new Set(), keep });
      w.log.push(`create ${id}`);
      if (!image) return;
      const vm = at(id);
      vm.imported = false;
      vm.state = 'starting';
      for (const stage of ['boot', 'system', 'desktop', 'account', 'copy', 'install', 'secure', 'check'] as const) {
        if (!vms.has(id)) throw new Bad('machine', 'unknown');
        vm.setup = { stage, ...(stage === 'install' && { download: { done: 120_000_000, total: 324_000_000 } }), ...(stage === 'account' && w.users.length > 1 ? { users: w.users } : {}) };
        tell(vm);
        do { await rest(15); } while (vms.has(id) && vm.setup.users);
      }
      delete vm.setup;
    },
    chooseUser: (id: string, user: string) => {
      const setup = at(id).setup;
      if (!setup?.users?.includes(user)) throw new Bad('machine', 'unknown');
      delete setup.users;
      w.log.push(`user ${user}`);
    },
    boot: async (id: string) => {
      const vm = at(id);
      vm.state = 'starting'; vm.pid = 1000 + ++boots; tell(vm);
      await rest(30);
      if (w.failBoot.delete(id)) { down(vm, 'failed'); throw new Bad('machine', 'unknown'); }
      const imported = vm.imported === false;
      if (imported) vm.imported = true;
      const notify = !imported || w.onImported?.() !== false;
      Object.assign(vm, { state: 'on', agent: { url: w.url, token: `vm-${vm.pid}` } });
      w.log.push(`boot ${id}`);
      wakeUp(vm);
      if (notify) tell(vm);
    },
    shutDown: async (id: string) => { const off = rest(w.closing).then(() => { down(at(id), 'off'); }).finally(() => { shutting.delete(id); }); shutting.set(id, off); await off; w.log.push(`off ${id}`); },
    remove: async (id: string, failedImport: boolean) => {
      if (w.failRemove) throw new Bad('machine', 'unknown');
      const vm = vms.get(id);
      if (!vm) return 'removed';
      if (failedImport && vm.imported !== false) return vm.imported ? seen(vm) : 'unknown';
      await shutting.get(id); down(vm, 'off'); vms.delete(id); rmSync(vm.keep, { recursive: true, force: true }); w.log.push(`remove ${id}`);
      return 'removed';
    },
    close: async () => { for (const vm of vms.values()) if (vm.state !== 'off') down(vm, 'off'); w.log.push('close'); await rest(20); },
    joinScreen: (id: string, ticket: string) => { at(id); w.log.push(`screen ${id} ${ticket}`); }, typeText: (id: string) => { at(id); }, setClipboard: (id: string) => { at(id); return false; },
    secretGet: (n: string) => w.secrets.get(n) ?? null, secretSet: (n: string, v: string) => { w.secrets.set(n, v); }, secretRemove: (n: string) => { w.secrets.delete(n); },
    now: (a: { token: string }) => { const { job } = on(a); return job && { job: job.order.id, state: job.state }; },
    last: (a: { token: string }) => { const vm = on(a); return vm.job ? vm.seq : 0; },
    tidy: (a: { token: string }, names: string[] | null) => {
      const vm = on(a);
      if (vm.job && !over(vm.job.state)) throw new Bad('hands', 'not-now');
      if (names?.some((n) => !n || n.includes('/') || n === '..')) throw new Bad('hands', 'unknown');
      const go = readdirSync(work(vm)).filter((n) => w.oldTidy || !names || names.includes(n)), old = join(vm.keep, 'old', `${vm.seq}-${Date.now()}`);
      if (go.length) mkdirSync(old, { recursive: true });
      for (const n of go) renameSync(join(work(vm), n), join(old, n));
      w.log.push(`tidy ${vm.id} ${names ? names.join('、') : 'all'}`);
    },
    start: async (a: { token: string }, order: Job) => {
      await rest(w.giving);
      if (order.model.name.includes(':')) throw new Bad('hands', 'unknown');
      const vm = on(a);
      if (vm.job && !over(vm.job.state)) throw new Bad('hands', 'not-now');
      for (const f of order.files) if (!existsSync(join(work(vm), f))) throw new Bad('hands', 'not-found');
      const j: Working = { order, using: order.model.token, token: order.model.token, state: 'working', deeds: deeds(order), step: 0, question: null, hints: [], waiting: null, gone: false, wake: null };
      if (vm.job) vm.before = vm.job;
      vm.job = j;
      w.log.push(`start ${order.id} ${vm.id}`);
      void run(vm, j);
    },
    hint: async (a: { token: string }, id: string, text: string) => {
      const [vm, j] = doing(a, id);
      if (j.state === 'working') await settles(vm, j);
      j.hints.push(text); w.log.push(`hint ${id} ${text}`);
      if (j.state === 'paused') j.noted = true;
      else goOn(vm, j, true);
    },
    pause: async (a: { token: string }, id: string) => { const [vm, j] = doing(a, id); if (j.state === 'asking') { w.log.push(`pause ${id} asking`); return 'asking'; }
      await settles(vm, j); state(vm, j, 'paused'); w.log.push(`pause ${id}`); return 'paused'; },
    resume: (a: { token: string }, id: string, how: { touched: boolean; note: string }) => { const [vm, j] = doing(a, id); if (j.state !== 'paused') throw new Bad('hands', 'not-now'); w.log.push(`resume ${id} ${how.touched} ${how.note}`); j.using = j.token; goOn(vm, j, how.touched); },
    answer: async (a: { token: string }, id: string, q: string, x: unknown) => { await rest(w.answering); if (w.deaf) throw new Bad('hands', 'not-now'); const [, j] = doing(a, id); if (j.state !== 'asking' || j.question?.id !== q) throw new Bad('hands', 'not-now'); w.log.push(`answer ${id} ${JSON.stringify(x)}`); j.waiting?.(x); },
    stop: (a: { token: string }, id: string) => { const vm = on(a); if (vm.job?.order.id !== id) return; const j = vm.job; j.gone = true; j.wake?.(); j.waiting?.(null); if (!['done', 'failed', 'stopped'].includes(j.state)) state(vm, j, 'stopped'); w.log.push(`stop ${id}`); },
    renew: (a: { token: string }, token: string) => { const vm = on(a), j = vm.job; w.log.push('renew'); if (!j) return; j.token = token; if (j.state === 'needs-token') { j.using = token; void run(vm, j); } },
    files: (a: { token: string }) => { const dir = work(on(a)); return readdirSync(dir).map((name) => seenAt(dir, name)); },
    everywhere: (a: { token: string }) => { const vm = on(a), dir = work(vm), far = away(vm); return [...readdirSync(dir).map((name) => seenAt(dir, name)), ...listed(far).map((name) => seenAt(far, name)), ...w.elsewhere]; },
    put: (a: { token: string }, name: string, from: string) => { const to = join(work(on(a)), name); if (existsSync(to)) throw new Bad('hands', 'exists'); copyFileSync(from, to); },
    fetch: (a: { token: string }, name: string, to: string) => { const vm = on(a), here = join(work(vm), name), from = existsSync(here) || w.onlyWork ? here : join(away(vm), name); if (!existsSync(from)) throw new Bad('hands', 'not-found'); cpSync(from, to); },
    shot: (a: { token: string }, name: string | null) => { const { job } = on(a); w.log.push(`shot ${name ?? 'now'}`); return (w.shots[name ?? 'now'] ?? w.shots[`${job?.order.id}/${name ?? 'now'}`])?.toString('base64') ?? PNG; },
    page: (a: { token: string }) => { on(a); return w.page; },
    read: (a: { token: string }, name: string, into: string) => { const from = join(work(on(a)), name); if (!existsSync(from)) throw new Bad('hands', 'not-found'); writeFileSync(join(into, '1.png'), w.picture); const body = readFileSync(from); return { text: isDocx(body) ? textOf(body) : body.toString('utf8'), pictures: ['1.png'], cut: false }; },
    set: (some: Partial<World>) => { Object.assign(w, some); }, peek: () => ({ log: w.log, asked: w.asked, secrets: [...w.secrets], machines: [...vms.values()].map(seen) }),
    breakMachine: (id: string, how: 'off' | 'failed' | 'cut') => w.breakMachine(id, how), drop: () => w.drop(), failBoot: (id: string) => { w.failBoot.add(id); },
  };

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://x');
    if (url.pathname === '/machines') { watchers.add(response); response.on('close', () => watchers.delete(response)); response.writeHead(200).flushHeaders(); for (const vm of vms.values()) response.write(JSON.stringify(seen(vm)) + '\n'); return; }
    if (url.pathname === '/events') {
      const vm = [...vms.values()].find((v) => v.agent?.token === url.searchParams.get('token'));
      if (!vm) { response.writeHead(401).end(); return; }
      response.writeHead(200).flushHeaders();
      for (const e of vm.events) if (e.seq > Number(url.searchParams.get('after'))) response.write(JSON.stringify(e) + '\n');
      vm.listeners.add(response);
      response.on('close', () => vm.listeners.delete(response));
      return;
    }
    const good = request.headers.authorization?.includes('good') === true;
    if (url.pathname === '/key') { response.writeHead(w.provider === 'offline' ? 503 : good && w.provider === 'ok' ? 200 : 401).end(); return; }
    void (async () => {
      const parts: Buffer[] = [];
      for await (const part of request) parts.push(part as Buffer);
      if (!parts.length) { response.writeHead(404).end(); return; }
      const body = JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
      if (url.pathname === '/model') {
        if (w.provider === 'offline') { response.writeHead(503).end(); return; }
        if (!good || w.provider === 'bad') { response.writeHead(401).end('{}'); return; }
        const asked = body as Asked;
        w.asked.push(asked);
        if (w.think && !['arrange', 'verdict', 'look'].includes(asked.tools[0]?.function.name ?? '')) await rest(w.think);
        if (w.judge && asked.tools[0]?.function.name === 'verdict') await rest(w.judge);
        response.end(JSON.stringify(script(asked)));
        return;
      }
      const { what, args } = body as { what: string; args: never[] };
      const doIt = Object.hasOwn(does, what) ? does[what] : undefined;
      try {
        if (!doIt) throw new Bad('hands', 'unknown');
        response.end(JSON.stringify({ value: (await doIt(...args)) ?? null }));
      } catch (e) { response.end(JSON.stringify({ error: e instanceof Bad ? { kind: e.kind, why: e.why } : { kind: 'hands', why: 'unknown' } })); if (!(e instanceof Bad)) console.error(e); }
    })();
  });
  await new Promise<void>((ok) => server.listen(port, '127.0.0.1', ok));
  w.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return w;
}

if (process.argv[1]?.endsWith('world.ts')) console.log(JSON.stringify({ url: (await world(process.argv[2] as string)).url }));
