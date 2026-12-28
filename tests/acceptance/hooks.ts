// Substitute files or instructions at the guest boundary while leaving the captain and review logic intact.
import { copyFileSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Hands, HandsEvent } from '../../src/backend/hands/index.ts';

export interface Rule {
  when: string;
  made?: Record<string, string>;
  other?: string;
}
type Body<T> = T extends unknown ? Omit<T, 'seq' | 'at' | 'job'> : never;

export function hooked(hands: Hands, rules: Rule[], note: (row: Record<string, unknown>) => void, keep: string | null = null): Hands {
  for (const r of rules) {
    if (!r.when || (r.made === undefined) === (r.other === undefined)) throw new Error('Each rule needs when and exactly one of made or other');
    for (const path of Object.values(r.made ?? {})) if (!statSync(path).isFile()) throw new Error(`Missing file: ${path}`);
  }
  let reads = 0;
  const left = [...rules], fakes = new Map<string, string>();
  const listeners = new Map<string, { seq: number; got: (e: HandsEvent) => void | Promise<void> }>();
  const tell = async (token: string, job: string, body: Body<HandsEvent>) => {
    const to = listeners.get(token);
    if (!to) throw new Error('nobody listens');
    to.seq += 0.001;
    await to.got({ ...body, seq: to.seq, at: Date.now(), job } as HandsEvent);
  };
  return {
    ...hands,
    async read(agent, name, into) {
      const from = Date.now(), n = ++reads, row = { read: name, n, into: into.split(/[\\/]/).slice(-4).join('/') };
      const took = () => ({ seconds: (Date.now() - from) / 1000 });
      try {
        const got = await hands.read(agent, name, into);
        note({ ...row, ...took(), cut: got.cut, pictures: got.pictures.length, text: got.text });
        if (keep) try { const to = join(keep, String(n)); mkdirSync(to, { recursive: true }); got.pictures.forEach((p, k) => { copyFileSync(join(into, p), join(to, `${k + 1}${/\.\w+$/.exec(p)?.[0] ?? ''}`)); }); } catch (e) { note({ ...row, notKept: String(e) }); }
        return got;
      } catch (e) { note({ ...row, ...took(), error: String(e) }); throw e; }
    },
    async start(agent, job) {
      const k = job.previous ? -1 : left.findIndex((r) => job.text.includes(r.when)), rule = left[k];
      if (!rule) return hands.start(agent, job);
      left.splice(k, 1);
      note({ job: job.id, when: rule.when, boss: job.text, ...(rule.other === undefined ? { made: rule.made } : { other: rule.other }) });
      if (rule.other !== undefined) return hands.start(agent, { ...job, text: rule.other });
      const made = Object.entries(rule.made ?? {});
      for (const [name, from] of made) await hands.put(agent, name, from);
      fakes.set(agent.token, job.id);
      setTimeout(() => void (async () => {
        await tell(agent.token, job.id, { type: 'state', state: 'working' });
        await tell(agent.token, job.id, { type: 'plan', steps: [{ id: '1', text: 'Create and save the requested file', state: 'done' }] });
        await tell(agent.token, job.id, { type: 'state', state: 'done', summary: 'Done' });
      })().catch((e: unknown) => note({ job: job.id, error: String(e) })), 200);
    },
    async now(agent) {
      const real = await hands.now(agent), id = fakes.get(agent.token);
      return id && (!real || ['done', 'failed', 'stopped'].includes(real.state)) ? { job: id, state: 'done' } : real;
    },
    watch(agent, after, got) {
      const me = { seq: after, got };
      listeners.set(agent.token, me);
      const stop = hands.watch(agent, Math.floor(after), async (e) => { me.seq = Math.max(me.seq, e.seq); await got(e); });
      return () => { if (listeners.get(agent.token) === me) listeners.delete(agent.token); stop(); };
    },
  };
}
