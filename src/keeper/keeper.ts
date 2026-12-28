/** Each computer has its own machine.json, disk.qcow2 and serial.log. Tokens stay in memory. */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { freemem, totalmem } from 'node:os';
import { join, parse, relative, resolve } from 'node:path';
import type { Flag, Load, Settings, Spec, StartFail } from '../contract/index.ts';
import { MachineError, type Display, type Machine, type Removal, type Setup } from '../backend/machines/index.ts';
import { writeWhole } from '../wire/whole.ts';
import type { Images } from './images.ts';
import { Meter, system } from './load.ts';
import { INITRD, lay, told } from './pack.ts';
import type { Place, Places } from './places.ts';
import { prepare, type Import } from './own.ts';
import { issue, source } from './source.ts';
import { bootLog, reason, serialTail } from './reason.ts';
import { BOOT, Vm, tool } from './vm.ts';

interface Card { v: 1; language?: Settings['language']; own?: true; imported?: true; id: string; spec: Spec; display: Display; image: string; flag?: Flag }
interface Box {
  card: Card; state: Machine['state']; why: StartFail | null; vm: Vm | null;
  opening: { stop: AbortController; done: Promise<void> } | null;
  closing: Promise<void> | null;
  /** Free memory in GB before boot. */
  before: number;
}
interface Want { id: string; language?: Settings['language']; spec: Spec; display: Display; image: string | null; flag?: Flag }
export interface Options {
  dir: string; qemu: string; net: string; /** Without a guest pack, boot directly from the image. */ pack?: string | undefined; images: Images; places: Places | null; leash: (pid: number) => void;
  log: (what: string, id?: string, more?: string) => void;
  /** Cumulative CPU time in milliseconds. Omit to disable per-computer CPU reporting. */
  cpu?: (pid: number) => number | null;
  /** Tests use shorter boot and shutdown deadlines. */
  patience?: { boot: number; stop: number };
}
const GB = 2 ** 30;
const ID = /^[\w-]{1,64}$/;
/** Sparse disks can fill the remaining space soon after boot. */
const LEAST = 2 * GB;
/** Keep the marker until the last step of deletion. It also covers imports awaiting their first successful boot. */
const REMOVING = 'removing';

export class Keeper {
  onChange: (machine: Machine) => void = () => {};
  onClipboard: (id: string, text: string) => void = () => {};
  readonly #boxes = new Map<string, Box>();
  readonly #building = new Map<string, string>();
  readonly #imports = new Map<string, Import & { version: string; bytes: number }>();
  readonly #creating = new Map<string, { stop: AbortController; done: Promise<void> }>();
  readonly #o: Options;
  readonly #patience: { boot: number; stop: number };
  /** An unknown directory may depend on any image version. Skip pruning. */
  #strange = false;
  readonly #meter: Meter;
  #relay = 0;
  #closed = false;

  constructor(options: Options) {
    this.#o = options;
    this.#meter = new Meter(system(options.cpu ?? (() => null)));
    options.images.inUse = version => this.#strange || [...this.#boxes.values()].some(b => b.card.image === version)
      || [...this.#imports.values()].some(j => j.version === version) || [...this.#building.values()].includes(version);
    this.#patience = options.patience ?? { boot: 150_000, stop: 25_000 };
    mkdirSync(options.dir, { recursive: true });
    for (const one of readdirSync(options.dir, { withFileTypes: true })) {
      if (!one.isDirectory()) continue;
      const dir = join(options.dir, one.name);
      // Retry cleanup later so other computers can start.
      if (this.#useless(dir)) { try { this.#wipe(one.name); } catch (e) { this.#o.log('wipe', one.name, (e as Error).message); } continue; }
      let card: Card;
      try {
        card = JSON.parse(readFileSync(join(dir, 'machine.json'), 'utf8')) as Card;
        if (card?.v !== 1 || card.id !== one.name || !card.image) throw new Error('not a card this version knows');
      } catch (e) {
        // Unrecognized directories may still contain user disks.
        this.#strange = true;
        this.#o.log('kept', one.name, `cannot read machine.json: ${(e as NodeJS.ErrnoException).code ?? (e as Error).name}`);
        continue;
      }
      this.#boxes.set(card.id, { card, state: 'off', why: null, vm: null, opening: null, closing: null, before: 0 });
      // A forced shutdown can leave files behind.
      try { for (const f of readdirSync(dir)) if (f === INITRD || BOOT.test(f)) rmSync(join(dir, f), { force: true }); } catch (e) { this.#o.log('boot files', one.name, (e as Error).message); }
    }
    this.#tidy();
  }

  get busy(): boolean { return !!this.#creating.size || [...this.#boxes.values()].some((b) => b.vm || b.opening); }
  get list(): Machine[] { return [...this.#boxes.values()].map((b) => this.#show(b)); }
  connect({ relay }: { relay: number }): Machine[] { this.#relay = relay; return this.list; }

  /** Share image verification across duplicate creation requests. */
  create(want: Want): Promise<void> {
    const current = this.#creating.get(want.id);
    if (current) return current.done;
    const stop = new AbortController();
    const done = this.#create(want, stop).finally(() => { this.#creating.delete(want.id); this.#building.delete(want.id); });
    this.#creating.set(want.id, { stop, done });
    return done;
  }
  async #create({ id, spec, display, image, flag, language = 'zh' }: Want, stop: AbortController): Promise<void> {
    if (!ID.test(id)) throw new MachineError('unknown', 'bad id');
    if (this.#boxes.has(id)) return; // The backend may have missed the original confirmation.
    if (this.#closed) throw new MachineError('unknown', 'closing');
    if (image !== null) return this.#import(id, spec, display, image, stop, language, flag);
    const dir = join(this.#o.dir, id);
    this.#space();
    const got = await this.#o.images.forNew(download => this.onChange({ id, state: 'starting', download, agent: null, pid: null, why: null }), stop.signal);
    stop.signal.throwIfAborted();
    if (this.#closed) throw new MachineError('unknown', 'closing');
    this.#building.set(id, got.version);
    // Never overwrite a disk that has booted without an explicit removal request.
    if (existsSync(dir)) { if (!this.#useless(dir)) throw new MachineError('unknown', 'the folder holds another machine'); this.#wipe(id); }
    mkdirSync(dir);
    try {
      await this.#img(dir, undefined, 'create', '-q', '-f', 'qcow2', '-b', relative(dir, join(got.dir, 'base.qcow2')), '-F', 'qcow2', 'disk.qcow2', `${spec.disk}G`);
      const card: Card = { v: 1, language, id, spec, display, image: got.version, ...(flag ? { flag } : {}) };
      writeWhole(join(dir, 'machine.json'), JSON.stringify(card));
      this.#boxes.set(id, { card, state: 'off', why: null, vm: null, opening: null, closing: null, before: 0 });
    } catch (e) { this.#wipe(id); throw e; }
    this.#o.log('created', id, got.version);
  }

  cancelImports(): void { for (const job of this.#imports.values()) job.stop.abort(issue('cancelled')); }

  async chooseUser(id: string, user: string): Promise<void> {
    const choose = this.#imports.get(id)?.choose;
    if (!choose) throw issue('account');
    choose(user);
  }

  async #import(id: string, spec: Spec, display: Display, path: string, stop: AbortController, language: Settings['language'], flag?: Flag): Promise<void> {
    const dir = join(this.#o.dir, id);
    const report = (setup: Setup) => this.onChange({ id, setup, state: 'starting', pid: null, why: null, agent: null });
    const job = {
      mirror: (name: string) => this.#o.log('mirror', id, name),
      log: (message: string) => this.#o.log('import', id, message),
      report, stop, bootMs: this.#patience.boot, choose: null, bytes: 0, version: '',
      reserve: (bytes: number) => {
        const { bavail, bsize } = statfsSync(dir);
        const other = [...this.#imports.values()].reduce((n, j) => n + j.bytes, 0);
        job.bytes = bytes;
        return bytes + other + LEAST - bavail * bsize;
      },
    };
    this.#imports.set(id, job);
    const { signal } = job.stop;
    const timeout = () => job.stop.abort(issue('timeout'));
    let late = setTimeout(timeout, 180_000);
    let place: Place | null = null, made = false;
    try {
      const src = await source(path, signal, this.#o.leash, () => stop.abort(issue('changed')));
      try {
        clearTimeout(late);
        late = setTimeout(timeout, 3_600_000);
        const image = await this.#o.images.forNew(download => this.onChange({ id, state: 'starting', download, agent: null, pid: null, why: null }), signal, true);
        signal.throwIfAborted();
        if (image.version.endsWith('-test')) throw new MachineError('image');
        job.version = image.version;
        clearTimeout(late);
        late = setTimeout(timeout, 180_000);
        mkdirSync(dir);
        made = true;
        // Power can fail between moving the disk and verifying the first boot. Persist the marker locally.
        writeFileSync(join(dir, REMOVING), '', { flag: 'wx', flush: true });
        await this.#img(dir, signal, 'create', '-q', '-f', 'qcow2', 'disk.qcow2', `${spec.disk}G`);
        place = await this.#o.places?.claim(`deskmuster-${id}`, signal, 4.5) ?? null;
        signal.throwIfAborted();
        clearTimeout(late);
        await src.verify();
        await prepare({ id, dir, image, display, relay: 0, cores: spec.cores, memory: spec.memory,
          qemu: this.#o.qemu, net: this.#o.net, leash: this.#o.leash }, src, spec.disk, job, (pid) => place?.hold(pid));
        await src.verify();
        signal.throwIfAborted();
      } finally { await src.release(); }
      const card: Card = { v: 1, language, id, spec, display, own: true, image: job.version, ...(flag ? { flag } : {}) };
      writeWhole(join(dir, 'machine.json'), JSON.stringify(card));
      this.#boxes.set(id, { card, state: 'off', why: null, vm: null, opening: null, closing: null, before: 0 });
      report({ stage: 'check' });
    } catch (e) {
      if (made) this.#wipe(id);
      if (signal.aborted) throw signal.reason;
      if (e instanceof MachineError) throw e;
      throw (e as NodeJS.ErrnoException).code === 'ENOSPC' ? new MachineError('no-disk') : issue('stopped');
    } finally {
      clearTimeout(late);
      place?.free();
      this.#imports.delete(id);
    }
  }

  async start(id: string): Promise<void> {
    const box = this.#box(id);
    await box.closing;
    if (this.#closed) throw new MachineError('unknown', 'closing');
    if (box.state === 'on') return;
    if (!box.opening) {
      const stop = new AbortController();
      const done = this.#open(box, stop.signal).finally(() => { box.opening = null; });
      done.catch(() => {});
      box.opening = { stop, done };
    }
    await box.opening.done;
  }

  async #open(box: Box, stop: AbortSignal, update = true): Promise<void> {
    const { id, spec, display, flag } = box.card, dir = join(this.#o.dir, id), t0 = performance.now();
    let place: Place | null = null, vm: Vm | null = null, late: NodeJS.Timeout | undefined;
    let initrd: string | undefined, ready = false;
    try {
      // A retry still counts as starting. Reserve its memory only once.
      if (update) box.before = this.memory().free;
      this.#set(box, 'starting');
      this.#space();
      const image = await this.#o.images.ready(box.card.image);
      place = await this.#o.places?.claim(`deskmuster-${id}`, stop, box.card.own ? 4.5 : 0) ?? null;
      stop.throwIfAborted();
      const pack = update && this.#o.pack && (!box.card.own || box.card.imported) ? lay(this.#o.pack, dir, image) : null;
      if (typeof pack === 'string') this.#o.log('no pack', id, pack);
      const laid = typeof pack === 'string' ? null : pack;
      vm = new Vm({ id, dir, language: box.card.language ?? 'zh', initrd: laid?.initrd, cores: spec.cores, memory: spec.memory, display, image, relay: this.#relay, qemu: this.#o.qemu, net: this.#o.net, leash: this.#o.leash });
      vm.onClipboard = (text) => this.onClipboard(id, text);
      initrd = laid?.initrd;
      await vm.begin();
      place?.hold(vm.pid);
      box.vm = vm;
      this.#set(box, 'starting');
      this.#o.log('running', id, `pid ${vm.pid}, ${Math.round(performance.now() - t0)} ms`);
      const limit = new AbortController();
      late = setTimeout(() => limit.abort(new Error('too slow')), this.#patience.boot);
      const versions = await vm.ready(AbortSignal.any([stop, limit.signal]), (step) => this.#o.log(step, id, `${Math.round(performance.now() - t0)} ms`));
      if (laid) {
        const line = told(this.#serial(dir)), now = vm.guest || /^ok (\w+)/.exec(line)?.[1] || '';
        this.#o.log(now === laid.version ? 'pack' : 'old guest', id, now === laid.version ? line || now : `wants ${laid.version}, runs ${now || 'unknown'}: ${line || 'nothing on the serial line'}`);
      }
      ready = true;
      if (box.card.own) {
        const checked = await vm.help('verify', {}, 5000) as { verified?: boolean };
        if (checked.verified !== true) throw issue('secure');
      }
      // Older images cannot set wallpaper. Boot still succeeded.
      if (flag) await vm.help('desk', { flag }, 3000).catch((e: unknown) => { this.#o.log('desk', id, (e as Error).message); });
      if (box.card.own && !box.card.imported) {
        // Persist delivery before notifying the backend. It may exit before saving the final progress update.
        stop.throwIfAborted();
        const card: Card = { ...box.card, imported: true };
        try {
          writeWhole(join(dir, 'machine.json'), JSON.stringify(card), true);
          rmSync(join(dir, REMOVING), { force: true });
        } catch (e) { throw (e as NodeJS.ErrnoException).code === 'ENOSPC' ? new MachineError('no-disk') : issue('record'); }
        box.card = card;
      }
      stop.throwIfAborted();
      void this.#watch(box, vm, place, initrd);
      this.#set(box, 'on');
      this.#o.log('on', id, `${Math.round(performance.now() - t0)} ms, ${versions}`);
    } catch (e) {
      if (vm && !vm.end && vm.pid) {
        const incompatible = e instanceof MachineError && e.why === 'guest-version';
        await vm.stop(initrd || stop.aborted || incompatible ? this.#patience.stop : 0);
      }
      this.#discard(id, initrd);
      place?.free();
      box.vm = null;
      if (stop.aborted) { this.#set(box, 'off'); throw new MachineError('unknown', 'stopped'); }
      let why = e instanceof MachineError ? e.why : 'unknown';
      if (vm?.pid) {
        const serial = this.#serial(dir);
        if (serial) this.#o.log('serial', id, serialTail(serial));
        const denied = box.card.own && /dm-check-failed (\d{1,4})/.exec(serial);
        if (denied) {
          this.#o.log('account check', id, denied[1]);
          this.#set(box, 'failed', 'image');
          throw issue('secure');
        }
        if (why === 'unknown') why = reason(serial);
        if (initrd && !ready && (why === 'unknown' || why === 'image' || why === 'guest-version')) {
          this.#o.log('retry original initrd', id, why);
          return this.#open(box, stop, false);
        }
      }
      // Verify the image again if the cause is unclear.
      if (why === 'unknown') why = await this.#o.images.ready(box.card.image, true).then(() => 'unknown' as const, (x: MachineError) => x.why);
      if (why === 'unknown') why = await this.#img(dir, undefined, 'check', '-q', 'disk.qcow2').then(() => 'unknown' as const, (x: MachineError) => x.why === 'unknown' ? 'image' as const : x.why);
      this.#o.log('failed', id, `${why}: ${bootLog(`${(e as Error).message}\n${vm?.words ?? ''}`, vm?.token).trim()}`);
      this.#set(box, 'failed', why);
      if (box.card.own && e instanceof MachineError && e.issue) throw e;
      if (box.card.own && why === 'unknown') throw issue('check');
      throw new MachineError(why, (e as Error).message);
    } finally { clearTimeout(late); }
  }

  /** Windows keeps the file mapped until QEMU exits. */
  #discard(id: string, file?: string) {
    if (!file) return;
    try { rmSync(file, { force: true }); } catch (e) { this.#o.log('boot files', id, (e as Error).message); }
  }

  async #watch(box: Box, vm: Vm, place: Place | null, initrd?: string): Promise<void> {
    await vm.gone;
    this.#discard(box.card.id, initrd);
    place?.free();
    if (box.vm === vm) box.vm = null;
    this.#o.log('ended', box.card.id, `${vm.end?.clean ? 'clean' : vm.end?.why}\n${bootLog(vm.words, vm.token)}`.trim());
    if (vm.end?.clean) this.#set(box, 'off'); else this.#set(box, 'failed', vm.end?.why ?? 'unknown');
  }

  async shutDown(id: string, limit = this.#patience.stop): Promise<void> {
    const box = this.#box(id);
    if (box.closing) return box.closing;
    if (!box.vm && !box.opening) { if (box.state === 'failed') this.#set(box, 'off'); return; }
    box.closing = (async () => {
      const { opening, vm } = box;
      if (opening) { opening.stop.abort(new Error('stopped')); await opening.done.catch(() => {}); } else await vm?.stop(limit);
      await new Promise((ok) => setImmediate(ok)); // Let #watch finish cleanup.
    })().finally(() => { box.closing = null; });
    return box.closing;
  }

  async remove(id: string, failedImport = false): Promise<Removal> {
    if (!ID.test(id)) throw new MachineError('unknown', 'bad id');
    const creating = this.#creating.get(id);
    if (creating) {
      creating.stop.abort(issue('cancelled'));
      await creating.done.catch(() => {});
    }
    // Trust only the local removal marker. Stale backend records must never erase delivered disks or unknown directories.
    const box = this.#boxes.get(id), dir = join(this.#o.dir, id);
    if (box?.closing) await box.closing;
    if (failedImport) {
      if (box?.card.imported) return this.#show(box);
      if (!existsSync(join(dir, REMOVING))) return box || existsSync(dir) ? 'unknown' : 'removed';
    }
    if (box) {
      // Do not yield between checking and aborting the first boot. shutDown signals cancellation synchronously.
      await this.shutDown(id, 0);
      if (failedImport && box.card.imported) return this.#show(box);
      if (failedImport && !existsSync(join(dir, REMOVING))) return 'unknown';
      this.#boxes.delete(id);
    }
    this.#wipe(id);
    this.#tidy();
    if (box) this.#o.log('removed', id);
    return 'removed';
  }

  async joinScreen(id: string, ticket: string): Promise<void> { await this.#vm(id).join(ticket); }
  async setClipboard(id: string, text: string): Promise<boolean> {
    const reply = await this.#vm(id).help('clip', { text }) as { set?: boolean };
    return reply.set === true;
  }
  async typeText(id: string, text: string): Promise<void> { await this.#vm(id).help('text', { text }, 60_000); }

  /** Reserve memory that starting computers have yet to allocate. */
  memory(): { total: number; free: number } {
    let free = freemem() / GB;
    for (const b of this.#boxes.values()) if (b.state === 'starting') free = Math.min(free, b.before - b.card.spec.memory);
    return { total: totalmem() / GB, free: Math.max(0, free) };
  }

  /** Sample on demand for the usage page or a single computer. */
  async load(only: string | null): Promise<Load> {
    const boxes = [...this.#boxes.values()].filter((b) => only === null || b.card.id === only);
    const { whole, of } = await this.#meter.read(boxes.flatMap((b) => b.vm?.pid ? [b.vm.pid] : []));
    const machines = await Promise.all(boxes.map(async ({ card, vm, state }) => ({
      id: card.id, cpu: vm?.pid ? of.get(vm.pid) ?? null : null, used: vm && state === 'on' ? await vm.used() : null, disk: this.#size(card.id),
    })));
    const { blocks, bavail, bsize } = statfsSync(this.#o.dir);
    return { cpu: whole, disk: { name: /^([a-z]):/i.exec(parse(resolve(this.#o.dir)).root)?.[1]?.toUpperCase() ?? '', total: blocks * bsize / GB, free: bavail * bsize / GB }, machines };
  }
  #size(id: string): number {
    const dir = join(this.#o.dir, id);
    let bytes = 0;
    try { for (const f of readdirSync(dir)) bytes += statSync(join(dir, f)).size; } catch { /* Removal in progress. */ }
    return bytes / GB;
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.cancelImports();
    this.#o.images.stop();
    await Promise.allSettled([...this.#creating.values()].map(({ done }) => done));
    await Promise.all([...this.#boxes.keys()].map((id) => this.shutDown(id).catch(() => {})));
  }

  #box(id: string): Box { const box = this.#boxes.get(id); if (!box) throw new MachineError('missing'); return box; }
  #vm(id: string): Vm { const { vm } = this.#box(id); if (!vm) throw new MachineError('unknown', 'not running'); return vm; }
  #show({ card, state, why, vm }: Box): Machine {
    return { id: card.id, spec: card.spec, ...(card.own ? { own: true, imported: !!card.imported } : {}), ...(card.flag ? { flag: card.flag } : {}), state, why, pid: vm?.pid ?? null, agent: state === 'on' && vm ? { url: `http://127.0.0.1:${vm.port}`, token: vm.token } : null };
  }
  #set(box: Box, state: Machine['state'], why: StartFail | null = null): void { Object.assign(box, { state, why }); this.onChange(this.#show(box)); }
  #space(): void { const { bavail, bsize } = statfsSync(this.#o.dir); if (bavail * bsize < LEAST) throw new MachineError('no-disk'); }
  #serial(dir: string): string { try { return readFileSync(join(dir, 'serial.log'), 'latin1').slice(-20_000); } catch { return ''; } }
  /** An incomplete creation has no machine.json and has never booted. */
  #useless(dir: string): boolean { return existsSync(join(dir, REMOVING)) || (!existsSync(join(dir, 'machine.json')) && !existsSync(join(dir, 'serial.log'))); }
  #tidy(): void {
    if (this.#strange) return;
    const used = new Set(Array.from(this.#boxes.values(), (b) => b.card.image));
    for (const version of this.#building.values()) used.add(version);
    for (const job of this.#imports.values()) if (job.version) used.add(job.version);
    try { this.#o.images.tidy(used); } catch (e) { this.#o.log('tidy', '', (e as Error).message); }
  }
  #wipe(id: string): void {
    const dir = join(this.#o.dir, id), hard = { force: true, maxRetries: 10, retryDelay: 100 };
    if (!existsSync(dir)) return;
    // Mark before deleting so cleanup can resume after a crash.
    try { writeFileSync(join(dir, REMOVING), ''); } catch { rmSync(join(dir, 'serial.log'), hard); rmSync(join(dir, 'machine.json'), hard); }
    for (const f of readdirSync(dir)) if (f !== REMOVING) rmSync(join(dir, f), { ...hard, recursive: true });
    rmSync(dir, { ...hard, recursive: true });
  }
  #img(dir: string, signal: AbortSignal | undefined, ...args: string[]): Promise<void> {
    return new Promise((ok, no) => {
      execFile(tool(this.#o.qemu, 'qemu-img'), args, { cwd: dir, windowsHide: true, signal }, (e, _, words) => { if (e) no(new MachineError(reason(words), words.slice(0, 300) || e.message)); else ok(); });
    });
  }
}
