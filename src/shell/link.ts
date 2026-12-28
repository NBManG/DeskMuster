import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import {
  PROTOCOL, type Address, type CallName, type Calls, type FromBackend, type Link, type Reply, type ShellCalls, type State, type ToBackend, type Update,
} from '../contract/index.ts';
import { alive, launch } from '../wire/launch.ts';
import { readLines } from '../wire/lines.ts';

type Any = Calls & ShellCalls & { ping: Record<string, never> };
const PING_EVERY = 5000;
const ANSWER_WITHIN = 4000;
/** Hide brief disconnects. */
const QUIET_FOR = 1500;
const START_AGAIN_AFTER = 3000;

export class BackendLink {
  state: State | null = null;
  media: string | null = null;
  link: Link = 'connecting';
  onUpdate: (update: Update) => void = () => {};
  onLink: (link: Link) => void = () => {};

  readonly #data: string;
  readonly #script: string;
  readonly #env: Record<string, string>;
  #socket: Socket | null = null;
  #up = false;
  #stopped = false;
  #next = 1;
  #waiting = new Map<number, (reply: Reply | null) => void>();
  #startedAt = 0;
  #lostTimer: NodeJS.Timeout | null = null;

  constructor({ data, script, env }: { data: string; script: string; env: Record<string, string> }) {
    this.#data = data;
    this.#script = script;
    this.#env = env;
    this.#lostTimer = null;
    this.#dial();
    setInterval(() => { if (this.#up) void this.check(ANSWER_WITHIN); }, PING_EVERY).unref();
  }

  /** Probe immediately after wake instead of waiting for the next ping. */
  async check(within: number): Promise<void> {
    const socket = this.#socket;
    if (!socket || !this.#up) return;
    const reply = await this.#ask('ping', {}, within);
    if (!reply && this.#socket === socket) socket.destroy();
  }

  async call<K extends keyof Any>(name: K, args: Any[K]): Promise<Reply> {
    // Start the shutdown timeout once the request is on its way.
    if (name === 'quit' && !this.#up) return { ok: false, why: 'no-link' };
    for (let k = 0; !this.#up && k < 30; k++) await new Promise((ok) => setTimeout(ok, 100));
    // Waiting for the AI to stop or saving a large file can take time. Pings detect a dead backend.
    return (await this.#ask(name, args, 90_000)) ?? { ok: false, why: 'no-link' };
  }

  stop(): void { this.#stopped = true; this.#socket?.destroy(); }

  onClipboard: (from: { computer: string; text: string }) => void = () => {};

  #ask<K extends keyof Any>(name: K, args: Any[K], within: number): Promise<Reply | null> {
    return new Promise((done) => {
      const socket = this.#socket;
      if (!socket || !this.#up) { done(null); return; }
      const id = this.#next++;
      const late = setTimeout(() => { this.#waiting.delete(id); done(null); }, within);
      this.#waiting.set(id, (reply) => {
        clearTimeout(late);
        this.#waiting.delete(id);
        // If the backend removed its address, shutdown finished even if the reply was lost.
        if (reply === null && name === 'quit' && !existsSync(join(this.#data, 'backend.json'))) {
          this.#stopped = true;
          done({ ok: true });
        } else done(reply);
      });
      const what: ToBackend = { id, call: name as CallName, args };
      socket.write(JSON.stringify(what) + '\n');
    });
  }

  #dial(blocked?: string): void {
    if (this.#stopped) return;
    const again = () => setTimeout(() => this.#dial(), 100);
    let at: Address;
    try {
      at = JSON.parse(readFileSync(join(this.#data, 'backend.json'), 'utf8')) as Address;
    } catch { this.#start(); again(); return; }

    // An older backend may still be working. Wait for it to exit or change address before opening the same data.
    const wait = () => setTimeout(() => this.#dial(at.token), 1000);
    if (blocked && blocked === at.token && alive(at.pid)) { wait(); return; }
    const socket = connect(at.port, '127.0.0.1');
    this.#socket = socket;
    socket.setNoDelay(true);
    let refused = false, incompatible = false;
    // Another program may have reused a stale port.
    const mute = setTimeout(() => socket.destroy(), 2000);
    socket.on('connect', () => {
      if (at.protocol !== PROTOCOL) { incompatible = true; socket.destroy(); return; }
      socket.write(JSON.stringify({ hello: { protocol: PROTOCOL, token: at.token } } satisfies ToBackend) + '\n');
    });
    socket.on('error', () => { refused = true; });
    socket.on('close', () => {
      clearTimeout(mute);
      const was = this.#up;
      this.#up = false;
      this.#socket = null;
      for (const answer of [...this.#waiting.values()]) answer(null);
      if (this.#stopped) return;
      if (incompatible && alive(at.pid)) {
        if (this.#lostTimer) clearTimeout(this.#lostTimer);
        this.state = null;
        this.media = null;
        this.#tell('incompatible');
        wait();
        return;
      }
      if (was) this.#lostTimer = setTimeout(() => this.#tell('lost'), QUIET_FOR);
      else if (refused || !alive(at.pid)) { forget(this.#data, at); this.#start(); }
      again();
    });
    readLines(socket, (line) => {
      const said = JSON.parse(line) as FromBackend;
      if ('hello' in said) {
        if (said.hello.protocol !== PROTOCOL) { incompatible = true; socket.destroy(); return; }
        this.media = said.hello.media;
        this.#up = true;
        clearTimeout(mute);
        if (this.#lostTimer) clearTimeout(this.#lostTimer);
        this.#tell('up');
      } else if (!this.#up) socket.destroy();
      else if ('update' in said) {
        this.state = { ...this.state, ...said.update } as State;
        this.onUpdate(said.update);
      } else if ('clipboard' in said) this.onClipboard(said.clipboard);
      else this.#waiting.get(said.id)?.(said.reply);
    });
  }

  #tell(link: Link): void { if (this.link !== link) { this.link = link; this.onLink(link); } }

  #start(): void {
    if (Date.now() - this.#startedAt < START_AGAIN_AFTER) return;
    this.#startedAt = Date.now();
    mkdirSync(this.#data, { recursive: true });
    launch(this.#script, join(this.#data, 'backend.log'), { ...this.#env, DESKMUSTER_DATA: this.#data });
  }
}

function forget(data: string, old: Address): void {
  try {
    const path = join(data, 'backend.json');
    if ((JSON.parse(readFileSync(path, 'utf8')) as Address).token === old.token) rmSync(path);
  } catch { /* Another process replaced the address. */ }
}
