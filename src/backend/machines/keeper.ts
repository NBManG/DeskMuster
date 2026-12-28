import { mkdirSync, readFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import type { Load } from '../../contract/index.ts';
import { KEEPER, keeperPipe, type FromKeeper, type KeeperAddress, type KeeperCalls, type ToKeeper } from '../../wire/keeper.ts';
import { launch } from '../../wire/launch.ts';
import { readLines } from '../../wire/lines.ts';
import { MachineError, type Machine, type Machines, type Removal } from './index.ts';

const START_AGAIN_AFTER = 3000;
interface Waiting { ok: (value: never) => void; no: (why: Error) => void }

export class KeeperMachines implements Machines {
  onChange: (machine: Machine) => void = () => {};
  onClipboard: (id: string, text: string) => void = () => {};
  readonly #dir: string;
  readonly #script: string;
  readonly #env: Record<string, string>;
  #relay = 0;
  #socket: Socket | null = null;
  #up: Promise<void>;
  #resolveUp: (() => void) | null = null;
  #stopped = false;
  #startedAt = 0;
  #next = 1;
  readonly #waiting = new Map<number, Waiting>();
  /** Report only changes since the last connection. */
  #known: Map<string, string> | null = null;
  readonly #early = new Map<string, Machine>();
  #closing = false;

  constructor({ dir, script, env }: { dir: string; script: string; env: Record<string, string> }) {
    this.#dir = dir; this.#script = script; this.#env = env;
    this.#up = new Promise((ok) => { this.#resolveUp = ok; });
    mkdirSync(dir, { recursive: true });
  }

  async connect({ relay }: { relay: number }): Promise<Machine[]> {
    this.#relay = relay;
    if (!this.#socket) this.#dial();
    const list = this.#latest(await this.#call('connect', { relay }) as Machine[]);
    this.#known = new Map(list.map((m) => [m.id, JSON.stringify(m)]));
    return list;
  }
  create = async (want: Parameters<Machines['create']>[0]) => { await this.#call('create', want); };
  chooseUser = async (id: string, user: string) => { await this.#call('chooseUser', id, user); };
  start = async (id: string) => { await this.#call('start', id); };
  shutDown = async (id: string) => { await this.#call('shutDown', id); };
  async remove(id: string, failedImport = false): Promise<Removal> {
    const result = await this.#call('remove', id, failedImport) as Removal;
    if (result === 'removed') this.#known?.delete(id);
    return result;
  }
  joinScreen = async (id: string, ticket: string) => { await this.#call('joinScreen', id, ticket); };
  setClipboard = async (id: string, text: string) => await this.#call('setClipboard', id, text) === true;
  typeText = async (id: string, text: string) => { await this.#call('typeText', id, text); };
  memory = async () => await this.#call('memory') as { total: number; free: number };
  load = async (only: string | null) => await this.#call('load', only) as Load;
  async close(): Promise<void> {
    this.#closing = true;
    if (this.#relay) await this.#call('close').catch(() => {});
    this.detach();
  }
  detach(): void { this.#stopped = true; this.#socket?.destroy(); }

  async #call<K extends keyof KeeperCalls>(call: K, ...args: KeeperCalls[K]): Promise<unknown> {
    let late: NodeJS.Timeout | undefined;
    await Promise.race([this.#up, new Promise((_, no) => { late = setTimeout(() => no(new MachineError('unknown', 'no keeper')), this.#closing ? 3000 : 20_000); })]).finally(() => clearTimeout(late));
    if (this.#resolveUp) throw new MachineError('unknown', 'keeper is gone');
    return this.#ask(call, args);
  }
  #ask<K extends keyof KeeperCalls>(call: K, args: KeeperCalls[K]): Promise<unknown> {
    return new Promise((ok, no) => {
      const id = this.#next++;
      this.#waiting.set(id, { ok, no });
      this.#say({ id, call, args } as ToKeeper);
    });
  }
  #say(what: ToKeeper): void { this.#socket?.write(JSON.stringify(what) + '\n'); }

  #dial(): void {
    if (this.#stopped || this.#socket) return;
    const again = () => { setTimeout(() => this.#dial(), 100); };
    let at: KeeperAddress;
    try { at = JSON.parse(readFileSync(join(this.#dir, 'keeper.json'), 'utf8')) as KeeperAddress; } catch { this.#start(); again(); return; }
    const socket = this.#socket = connect(keeperPipe(this.#dir));
    let greeted = false;
    socket.on('connect', () => this.#say({ hello: { v: KEEPER, token: at.token } }));
    socket.on('error', () => {});
    socket.on('close', () => {
      this.#socket = null;
      this.#early.clear();
      if (!this.#resolveUp) this.#up = new Promise((ok) => { this.#resolveUp = ok; });
      if (!greeted) this.#start();
      for (const { no } of this.#waiting.values()) no(new MachineError('unknown', 'keeper is gone'));
      this.#waiting.clear();
      if (!this.#stopped) again();
    });
    readLines(socket, (line) => {
      const said = JSON.parse(line) as FromKeeper;
      if ('hello' in said) {
        greeted = true;
        if (said.hello.v === KEEPER) void this.#greet();
        else this.#ask('close', []).catch(() => {});
      } else if ('changed' in said) {
        if (this.#resolveUp || !this.#known) this.#early.set(said.changed.id, said.changed);
        else this.#heard(said.changed);
      } else if ('clipboard' in said) this.onClipboard(said.clipboard.id, said.clipboard.text);
      else {
        const w = this.#waiting.get(said.id);
        this.#waiting.delete(said.id);
        if ('why' in said) w?.no(new MachineError(said.why, said.detail, said.issue)); else w?.ok(said.value as never);
      }
    });
  }
  async #greet(): Promise<void> {
    if (this.#known) {
      let list: Machine[];
      try { list = await this.#ask('connect', [{ relay: this.#relay }]) as Machine[]; }
      catch { this.#socket?.destroy(); return; }
      const missing = new Set(this.#known.keys());
      for (const m of this.#latest(list)) { missing.delete(m.id); this.#heard(m); }
      for (const id of missing) this.#heard({ id, state: 'failed', why: 'missing', pid: null, agent: null });
    }
    this.#resolveUp?.();
    this.#resolveUp = null;
  }
  #latest(list: Machine[]): Machine[] {
    const byId = new Map(list.map((m) => [m.id, m]));
    for (const [id, m] of this.#early) byId.set(id, m);
    this.#early.clear();
    return [...byId.values()];
  }
  #heard(m: Machine): void {
    const now = JSON.stringify(m);
    if (!this.#known || this.#known.get(m.id) === now) return;
    this.#known.set(m.id, now);
    this.onChange(m);
  }

  #start(): void {
    if (this.#stopped || this.#closing || Date.now() - this.#startedAt < START_AGAIN_AFTER) return;
    this.#startedAt = Date.now();
    launch(this.#script, join(this.#dir, 'keeper.log'), { ...this.#env, DESKMUSTER_MACHINES: this.#dir });
  }
}
