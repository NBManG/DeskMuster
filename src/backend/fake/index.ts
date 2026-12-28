/** The test world runs in a separate process so its computers survive a backend crash. */
import { join } from 'node:path';
import type { Load } from '../../contract/index.ts';
import { HandsError, type Hands, type HandsEvent } from '../hands/index.ts';
import { MachineError, type Machine, type Machines, type Removal } from '../machines/index.ts';
import type { Secrets } from '../secrets/index.ts';
import type { Parts } from '../real/real.ts';
import { FakeRelay } from './relay.ts';

export type Rpc = <T>(what: string, ...args: unknown[]) => Promise<T>;

export function fakeParts(url: string, data?: string): Omit<Parts, 'data'> {
  const rpc: Rpc = async (what, ...args) => {
    let answer: { value?: unknown; error?: { kind: string; why: string } };
    try { answer = await (await fetch(`${url}/rpc`, { method: 'POST', body: JSON.stringify({ what, args }) })).json() as typeof answer; } catch { throw new HandsError('offline'); }
    const { error } = answer;
    if (error?.kind === 'machine') throw new MachineError(error.why as MachineError['why']);
    if (error) throw new HandsError(error.why as HandsError['why']);
    return answer.value as never;
  };
  return { machines: new FakeMachines(url, rpc), hands: fakeHands(url, rpc), relay: new FakeRelay(url, data && join(data, 'grants.json')), secrets: fakeSecrets(rpc), pace: Number(process.env.DESKMUSTER_PACE ?? 10) };
}

async function follow(address: () => string, stop: AbortSignal, got: (line: string) => void | Promise<void>, back: () => void = () => {}): Promise<void> {
  while (!stop.aborted) {
    try {
      const answer = await fetch(address(), { signal: stop });
      back();
      let kept = '';
      const words = new TextDecoder();
      for await (const part of answer.body ?? []) {
        kept += words.decode(part, { stream: true });
        const lines = kept.split('\n');
        kept = lines.pop() ?? '';
        for (const line of lines) if (line) await got(line);
      }
    } catch { /* Reconnect below. */ }
    if (!stop.aborted) await new Promise((ok) => setTimeout(ok, 100));
  }
}

class FakeMachines implements Machines {
  onChange: (machine: Machine) => void = () => {};
  onClipboard: (id: string, text: string) => void = () => {};
  readonly #stop = new AbortController();
  readonly #url: string;
  readonly #rpc: Rpc;
  constructor(url: string, rpc: Rpc) { this.#url = url; this.#rpc = rpc; }
  async connect(to: { relay: number }): Promise<Machine[]> {
    const list = await this.#rpc<Machine[]>('connect', to);
    void follow(() => `${this.#url}/machines`, this.#stop.signal, (line) => this.onChange(JSON.parse(line) as Machine));
    return list;
  }
  create = (want: Parameters<Machines['create']>[0]) => this.#rpc<void>('create', want);
  chooseUser = (id: string, user: string) => this.#rpc<void>('chooseUser', id, user);
  start = (id: string) => this.#rpc<void>('boot', id);
  shutDown = (id: string) => this.#rpc<void>('shutDown', id);
  remove = (id: string, failedImport = false) => this.#rpc<Removal>('remove', id, failedImport);
  joinScreen = (id: string, ticket: string) => this.#rpc<void>('joinScreen', id, ticket);
  typeText = (id: string, text: string) => this.#rpc<void>('typeText', id, text);
  setClipboard = (id: string, text: string) => this.#rpc<boolean>('setClipboard', id, text);
  memory = () => this.#rpc<{ total: number; free: number }>('memory');
  load = (only: string | null) => this.#rpc<Load>('load', only);
  close = async () => { this.#stop.abort(); await this.#rpc('close'); };
  detach = () => { this.#stop.abort(); };
}

function fakeHands(url: string, rpc: Rpc): Hands {
  return {
    now: (a) => rpc('now', a), last: (a) => rpc('last', a), tidy: (a, names) => rpc('tidy', a, names ?? null), start: (a, job) => rpc('start', a, job), hint: (a, job, text) => rpc('hint', a, job, text),
    pause: (a, job) => rpc('pause', a, job), resume: (a, job, how) => rpc('resume', a, job, how), answer: (a, job, q, x) => rpc('answer', a, job, q, x),
    stop: (a, job) => rpc('stop', a, job), renew: (a, token) => rpc('renew', a, token),
    files: (a) => rpc('files', a), everywhere: (a) => rpc('everywhere', a), put: (a, name, from) => rpc('put', a, name, from), fetch: (a, name, to) => rpc('fetch', a, name, to),
    shot: async (a, name) => new Uint8Array(Buffer.from(await rpc<string>('shot', a, name), 'base64')),
    page: (a) => rpc('page', a),
    read: (a, name, into) => rpc('read', a, name, into),
    watch(agent, after, got) {
      const stop = new AbortController();
      let at = after;
      void follow(() => `${url}/events?token=${encodeURIComponent(agent.token)}&after=${at}`, stop.signal, async (line) => {
        if (stop.signal.aborted) return;
        const e = JSON.parse(line) as HandsEvent;
        if (e.seq <= at) return;
        await got(e);
        at = e.seq;
      });
      return () => stop.abort();
    },
  };
}

function fakeSecrets(rpc: Rpc): Secrets {
  return { get: (name) => rpc('secretGet', name), set: (name, value) => rpc('secretSet', name, value), remove: (name) => rpc('secretRemove', name) };
}
