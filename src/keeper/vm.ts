/** Retest live display after changing QEMU arguments. */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { constants, setPriority } from 'node:os';
import { join, relative } from 'node:path';
import type { Settings, StartFail } from '../contract/index.ts';
import { MachineError, type Display } from '../backend/machines/index.ts';
import { readLines } from '../wire/lines.ts';
import type { Image } from './images.ts';
import { ADDRESS, onDisconnect, openNet, type Net } from './net.ts';
import { reason } from './reason.ts';

const WINDOWS = process.platform === 'win32';
export const BOOT = /^boot-[0-9a-f]+\.json$/;
export interface Wanted { id: string; language?: Settings['language']; dir: string; cores: number; memory: number; display: Display; image: Image; /** Optional initrd with the guest pack appended. */ initrd?: string | undefined; relay: number; qemu: string; net: string; leash: (pid: number) => void }
interface Waiting { ok: (value: unknown) => void; no: (why: Error) => void }

export const tool = (qemu: string, name: string): string => join(qemu, WINDOWS ? `${name}.exe` : name);
/** Escape commas by doubling them in QEMU options. */
const path = (text: string) => text.replaceAll(',', ',,');
const BALLOON = '/machine/peripheral/balloon';
const rest = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

// Language belongs to the disk. The host time zone can change between boots.
function desktop(language: Wanted['language']): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const valid = /^[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)*$/.test(zone);
  return `dm.language=${language === 'en' ? 'en' : 'zh'}${valid ? ' dm.timezone=' + zone : ''}`;
}

export class Vm {
  readonly token = randomBytes(32).toString('base64url');
  pid = 0;
  /** Guest version reported by hello. Older guests omit it. */
  guest = '';
  port = 0;
  /** A clean exit includes shutdown initiated inside the guest or requested by the keeper. */
  end: { clean: boolean; why: StartFail } | null = null;
  readonly gone: Promise<void>;
  onClipboard: (text: string) => void = () => {};
  /** QEMU diagnostics without tokens. */
  words = '';
  readonly #want: Wanted;
  #child: ChildProcess | null = null;
  #net: Net | null = null;
  get net(): Net | null { return this.#net; }
  #left!: () => void;
  #clean = false;
  #full = false;
  #next = 1;
  #polling = false;
  #unasked: NodeJS.Timeout | undefined;
  readonly #asked = new Map<number, Waiting>();
  readonly #helped = new Map<number, Waiting>();
  #helper: Socket | null = null;
  #greeted!: () => void;
  readonly #ready = new Promise<void>((ok) => { this.#greeted = ok; });

  constructor(want: Wanted) { this.#want = want; this.gone = new Promise((ok) => { this.#left = ok; }); }

  /** By return, QEMU is running and the temporary token file is gone. */
  async begin(): Promise<void> {
    const { id, dir, cores, memory, display, image, relay, qemu, leash } = this.#want, initrd = this.#want.initrd ?? join(image.dir, 'initrd.img');
    const net = this.#net = await openNet({ folder: this.#want.net, relay, leash });
    this.port = net.api;
    const pipe = `deskmuster-${randomBytes(16).toString('hex')}`, boot = `boot-${randomBytes(8).toString('hex')}.json`;
    // Use relative paths because QEMU may misread non-ASCII usernames.
    const near = (...to: string[]) => path(relative(dir, join(...to)));
    try {
      writeFileSync(join(dir, boot), JSON.stringify({ v: 1, token: this.token, model: net.relay }), { mode: 0o600 });
      writeFileSync(join(dir, 'serial.log'), ''); // Keep the file as evidence of a previous boot.
      const child = spawn(tool(qemu, 'qemu-system-x86_64'), [
        '-name', id, '-nodefaults', '-machine', 'q35', '-accel', 'whpx', '-cpu', 'host', '-smp', String(cores), '-m', String(Math.round(memory * 1024)), '-L', relative(dir, join(qemu, 'share')),
        '-kernel', relative(dir, join(image.dir, 'vmlinuz')), '-initrd', relative(dir, initrd),
        '-append', `root=/dev/vda rw quiet loglevel=3 console=ttyS0 console=tty0 ${ADDRESS} ${desktop(this.#want.language)} ${image.append}`.trim(),
        '-drive', 'file=disk.qcow2,if=none,id=d,discard=unmap', '-device', 'virtio-blk-pci,drive=d',
        '-netdev', `stream,id=n,server=off,addr.type=inet,addr.host=127.0.0.1,addr.port=${net.link}`, '-device', 'virtio-net-pci,netdev=n,romfile=',
        '-device', `virtio-gpu-pci,xres=${display.width},yres=${display.height}`,
        '-device', 'virtio-tablet-pci', '-device', 'virtio-keyboard-pci', '-device', 'virtio-rng-pci',
        '-device', 'virtio-serial-pci', '-chardev', `pipe,id=h,path=${pipe}`, '-device', 'virtserialport,chardev=h,name=deskmuster.0',
        // Append the device to preserve slot assignments. Use it only for memory statistics.
        '-device', 'virtio-balloon-pci,id=balloon',
        '-fw_cfg', `name=opt/deskmuster/boot,file=${near(dir, boot)}`,
        '-serial', 'file:serial.log', '-chardev', 'stdio,id=q,signal=off', '-mon', 'chardev=q,mode=control', '-display', 'dbus,p2p=yes',
      ], { cwd: dir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      this.#child = child;
      onDisconnect(net, child, () => {
        if (!this.end && !this.#clean && child.kill('SIGKILL')) this.words += '\nnet ended';
      });
      child.stderr.setEncoding('utf8').on('data', (d: string) => { this.words = (this.words + d).slice(-4000); });
      child.stdin.on('error', () => {});
      readLines(child.stdout, (line) => this.#said(line));
      child.on('error', (e) => { this.words += e.message; this.#over(false); });
      child.on('close', () => this.#over(this.#clean));
      if (child.pid === undefined) { await this.gone; throw this.failure(); }
      this.pid = child.pid;
      // Keep frame delivery responsive when other processes saturate the CPU.
      try { setPriority(this.pid, constants.priority.PRIORITY_ABOVE_NORMAL); } catch { /* Default priority still works. */ }
      // Require QEMU to exit if the keeper crashes.
      try { leash(this.pid); } catch { child.kill(); await this.gone; throw new MachineError('unknown', 'leash'); }
      this.#dial(WINDOWS ? `\\\\.\\pipe\\${pipe}` : `\0${pipe}`);
      await this.#qmp('qmp_capabilities');
    } finally { rmSync(join(dir, boot), { force: true, maxRetries: 5 }); if (!this.#child) net.stop(); }
  }

  /** Wait for the desktop, requested resolution and all three services. */
  async ready(stop: AbortSignal, report: (step: 'ready' | 'size' | 'hello') => void = () => {}): Promise<string> {
    const { width: w, height: h, scale } = this.#want.display;
    const halted = new Promise<never>((_, no) => {
      if (stop.aborted) no(stop.reason as Error);
      stop.addEventListener('abort', () => no(stop.reason as Error), { once: true });
      void this.gone.then(() => no(this.failure()));
    });
    halted.catch(() => {});
    const desktop = this.#ready.then(async () => {
      report('ready');
      await this.help('size', { w, h, scale }, 60_000);
      report('size');
    });
    desktop.catch(() => {});
    const [, versions] = await Promise.race([halted, Promise.all([desktop, this.#served(stop, () => report('hello'))])]);
    return versions;
  }
  async #served(stop: AbortSignal, served: () => void): Promise<string> {
    const version = (v?: string) => typeof v === 'string' && /^[\w.+-]{1,48}$/.test(v) ? v : '?';
    while (!stop.aborted && !this.end) {
      try {
        const answer = await fetch(`http://127.0.0.1:${this.port}/v1/hello`, { headers: { authorization: `Bearer ${this.token}` }, redirect: 'error', signal: AbortSignal.any([stop, AbortSignal.timeout(5000)]) });
        if (answer.ok) {
          const hello = await answer.json() as { protocol?: number; guest?: unknown; daemon?: string; noca?: string; services?: Record<string, boolean> } | null;
          // Computers retain their original images. Only the protocol version determines compatibility.
          if (typeof hello?.guest === 'string') this.guest = hello.guest.slice(0, 64);
          if (hello?.protocol !== 1) throw new MachineError('guest-version');
          if (['computer', 'browser', 'terminal'].every((k) => hello.services?.[k] === true)) { served(); return `daemon ${version(hello.daemon)}, NOCA ${version(hello.noca)}`; }
        }
      } catch (e) { if (e instanceof MachineError) throw e; /* Still starting. */ }
      await rest(250);
    }
    throw this.failure();
  }

  /** Allow a graceful shutdown before forcing power off. */
  async stop(limit: number): Promise<void> {
    this.#clean = true;
    if (limit) {
      void this.#qmp('system_powerdown').catch(() => {});
      await Promise.race([this.gone, rest(limit)]);
    }
    if (this.end) return;
    void this.#qmp('quit').catch(() => {});
    await Promise.race([this.gone, rest(5000)]);
    if (!this.end) this.#child?.kill('SIGKILL');
    await this.gone;
  }

  /** QEMU uses the ticket to connect directly to the display client. */
  async join(ticket: string): Promise<void> {
    await this.#qmp('get-win32-socket', { info: ticket, fdname: 'screen' });
    await this.#qmp('add_client', { protocol: '@dbus-display', fdname: 'screen' });
  }

  /** Guest memory in GB, or null until the driver reports. Stop sampling when no one is watching. */
  async used(): Promise<number | null> {
    if (this.end || !this.pid) return null;
    clearTimeout(this.#unasked);
    this.#unasked = setTimeout(() => { this.#polling = false; void this.#poll(0).catch(() => {}); }, 10_000);
    this.#unasked.unref();
    try {
      if (!this.#polling) { this.#polling = true; await this.#poll(2); }
      const { stats = {}, 'last-update': at = 0 } = await this.#qmp('qom-get', { path: BALLOON, property: 'guest-stats' }, 1500) as { stats?: Record<string, number>; 'last-update'?: number };
      const total = stats['stat-total-memory'], left = stats['stat-available-memory'];
      // QEMU uses very large sentinel values for missing fields.
      return at > 0 && typeof total === 'number' && typeof left === 'number' && left >= 0 && left <= total && total < 2 ** 50 ? (total - left) / 2 ** 30 : null;
    } catch { return null; }
  }
  #poll(secs: number): Promise<unknown> { return this.#qmp('qom-set', { path: BALLOON, property: 'guest-stats-polling-interval', value: secs }, 1500); }

  help(op: string, more: object, limit = 10_000): Promise<unknown> { return this.#ask(this.#helped, (id) => { if (!this.#helper) throw new Error('helper: not connected'); this.#helper.write(JSON.stringify({ id, op, ...more }) + '\n'); }, limit); }
  #qmp(execute: string, args?: object, limit = 30_000): Promise<unknown> { return this.#ask(this.#asked, (id) => this.#child?.stdin?.write(JSON.stringify({ execute, arguments: args, id }) + '\n'), limit); }
  #ask(list: Map<number, Waiting>, send: (id: number) => void, limit: number): Promise<unknown> {
    if (this.end) return Promise.reject(this.failure());
    const id = this.#next++;
    return new Promise((ok, no) => {
      const late = setTimeout(() => { list.delete(id); no(new Error('no answer')); }, limit);
      list.set(id, { ok: (v) => { clearTimeout(late); ok(v); }, no: (e) => { clearTimeout(late); no(e); } });
      try { send(id); } catch (e) { clearTimeout(late); list.delete(id); no(e as Error); }
    });
  }

  failure(): MachineError { return new MachineError(this.end?.why ?? 'unknown', 'qemu ended'); }

  #over(clean: boolean): void {
    if (this.end) return;
    this.end = { clean: clean && !this.#full, why: this.#full ? 'no-disk' : reason(this.words) };
    clearTimeout(this.#unasked);
    this.#helper?.destroy();
    this.#net?.stop();
    for (const list of [this.#asked, this.#helped]) { for (const w of list.values()) w.no(this.failure()); list.clear(); }
    this.#left();
  }

  #said(line: string): void {
    let m: { id?: number; return?: unknown; error?: { desc: string }; event?: string; data?: { guest?: boolean; nospace?: boolean } };
    try { m = JSON.parse(line) as typeof m; } catch { return; }
    if (m.event === 'SHUTDOWN' && m.data?.guest) this.#clean = true;
    // QEMU pauses on a full host disk. Shut down so the user can see the cause.
    if (m.event === 'BLOCK_IO_ERROR' && m.data?.nospace) { this.#full = true; void this.#qmp('quit').catch(() => {}); }
    this.#answer(this.#asked, m.id, m.error?.desc, m.return);
  }
  #answer(list: Map<number, Waiting>, id: number | undefined, error: string | undefined, value: unknown): void {
    const w = id === undefined ? undefined : list.get(id);
    if (!w) return;
    list.delete(id as number);
    if (error === undefined) w.ok(value); else w.no(new Error(error));
  }

  /** QEMU blocks until a client attaches to this pipe. */
  #dial(at: string): void {
    const s = connect(at);
    s.on('connect', () => { this.#helper = s; });
    s.on('error', () => { if (this.#helper !== s && !this.end) setTimeout(() => this.#dial(at), 25); });
    readLines(s, (line) => {
      let m: { id?: number; error?: string; event?: string; text?: string };
      try { m = JSON.parse(line) as typeof m; } catch { return; }
      if (m.event === 'ready') this.#greeted();
      else if (m.event === 'clip' && typeof m.text === 'string') this.onClipboard(m.text);
      else this.#answer(this.#helped, m.id, m.error, m);
    });
  }
}
