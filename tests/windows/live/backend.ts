// The benchmark uses real guests and fake model replies unless DESKMUSTER_BACKEND is real.
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeParts } from '../../../src/backend/fake/index.ts';
import { realParts } from '../../../src/backend/parts.ts';
import { WindowsSecrets } from '../../../src/backend/secrets/windows.ts';
import { createHands } from '../../../src/backend/hands/client.ts';
import { KeeperMachines } from '../../../src/backend/machines/keeper.ts';
import { RealBackend } from '../../../src/backend/real/real.ts';
import { serve } from '../../../src/backend/server.ts';
import { passOn } from '../../../src/wire/launch.ts';
import { world } from '../../fake/world.ts';

passOn();
const data = process.env.DESKMUSTER_DATA as string;
const script = fileURLToPath(new URL('../keeper/main.mjs', import.meta.url));
async function make(): Promise<RealBackend> {
  const from = process.env.DESKMUSTER_KEY_FROM;
  if (process.env.DESKMUSTER_BACKEND === 'real') return new RealBackend({ data, ...realParts(data, script), borrow: () => from ? WindowsSecrets.borrow(from) : Promise.resolve(null) });
  mkdirSync(join(data, 'world'), { recursive: true });
  const fake = await world(join(data, 'world'));
  const machines = new KeeperMachines({ dir: join(data, 'machines'), script, env: { DESKMUSTER_QEMU: process.env.DESKMUSTER_QEMU as string, DESKMUSTER_NET: process.env.DESKMUSTER_NET as string } });
  return new RealBackend({ data, ...fakeParts(fake.url), machines, hands: createHands() });
}
const backend = await make();
const join0 = backend.joinScreen.bind(backend);
backend.joinScreen = async (id, ticket) => { const reply = await join0(id, ticket); console.log(`join ${id} ${JSON.stringify(reply)}`); return reply; };
await serve(backend, data, () => { rmSync(join(data, 'backend.json'), { force: true }); process.exit(0); });
backend.run();
