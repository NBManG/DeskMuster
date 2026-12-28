// Run the backend in its own process so after.ts can terminate it during a task.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CallName, Calls } from '../../src/contract/index.ts';
import { createHands } from '../../src/backend/hands/client.ts';
import type { Hands } from '../../src/backend/hands/index.ts';
import { KeeperMachines } from '../../src/backend/machines/keeper.ts';
import { modelInfo } from '../../src/backend/models.ts';
import { RealBackend } from '../../src/backend/real/real.ts';
import { createRelay } from '../../src/backend/relay/relay.ts';

const [data, qemu, net, images, script, url, key] = process.argv.slice(2) as [string, string, string, string, string, string, string];
const send = (what: object) => { process.send?.(what); };
const note = (kind: string, value: unknown) => send({ note: kind, value });
const real = createHands();
type Agent = Parameters<Hands['now']>[0];
const agents = new Set<Agent>();
const guest = async (name: string | null) => Promise.all([...agents].map(async (a, i) => {
  const now = await real.now(a), shot = name === null ? null : Buffer.from(await real.shot(a, null));
  if (shot) writeFileSync(join(data, `${name}-${i}.img`), shot);
  return { now, shot: shot?.toString('base64') ?? null };
}));
const b = new RealBackend({
  data, secrets: { get: async () => key, set: async () => {}, remove: async () => {} },
  machines: new KeeperMachines({ dir: join(data, 'machines'), script, env: { DESKMUSTER_QEMU: qemu, DESKMUSTER_NET: net, DESKMUSTER_IMAGES: images } }),
  hands: { ...real,
    last: async (a) => { const now = await real.last(a); note('last', now); return now; },
    watch: (a, after, got) => { agents.add(a); const end = real.watch(a, after, (e) => { note('heard', [e.job, e.seq]); return got(e); }); return () => { agents.delete(a); end(); }; },
    pause: async (a, j) => { const got = await real.pause(a, j); note('pause', `${j} ${got}`); return got; },
    resume: async (a, j, how) => { await real.resume(a, j, how); note('resume', j); } },
  relay: createRelay({ ledger: join(data, 'ledger.jsonl'), grants: join(data, 'grants.json'), url: () => url, route: modelInfo, log: (row) => { if (row.error || (row.status as number) >= 400) note('relay', row); } }),
});
b.onUpdate = (update) => send({ update });
send({ update: b.state });
b.run();
process.on('message', (m: { id: number; call: string; args: never }) => {
  if (m.call === 'grant') { const [id, path] = m.args as [string, string]; b.grant(id, path); send({ id: m.id, reply: null }); return; }
  void (async () => {
    const { computer, text } = (m.args ?? {}) as { computer: string; text: string };
    const reply = m.call === 'close' ? await b.close(m.args) : m.call === 'typeText' ? await b.typeText(computer, text) : m.call === 'guest' ? await guest(m.args) : await b.call(m.call as CallName, m.args as Calls[CallName]);
    send({ id: m.id, reply: reply ?? null });
  })();
});
process.on('disconnect', () => { void b.close('quit').finally(() => process.exit()); });
