/** Production services. */
import { join } from 'node:path';
import { feed } from '../updates/manifest.ts';
import { createHands } from './hands/client.ts';
import { KeeperMachines } from './machines/keeper.ts';
import { PROVIDERS, modelInfo } from './models.ts';
import type { Parts } from './real/real.ts';
import { createRelay, type Options } from './relay/relay.ts';
import { WindowsSecrets } from './secrets/windows.ts';

declare const __DM_PUBLIC__: boolean;
export const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

/** The keeper runs in a separate process. */
export function realParts(data: string, keeper: string): Omit<Parts, 'data' | 'borrow'> {
  const testing = typeof __DM_PUBLIC__ !== 'undefined' && __DM_PUBLIC__ ? undefined : process.env.DESKMUSTER_TESTING;
  return {
    feed: process.env.DESKMUSTER_INSTALLED === '1' || feed?.localTest ? feed : null,
    machines: new KeeperMachines({ dir: join(data, 'machines'), script: keeper, env: { DESKMUSTER_QEMU: need('DESKMUSTER_QEMU'), DESKMUSTER_NET: need('DESKMUSTER_NET') } }),
    hands: createHands(),
    relay: createRelay({
      ledger: join(data, 'ledger.jsonl'), grants: join(data, 'grants.json'), url: (p) => PROVIDERS.find((x) => x.id === p)?.url, route: modelInfo,
      log: (row) => console.log(JSON.stringify(row)), ...(testing ? { testing: JSON.parse(testing) as NonNullable<Options['testing']> } : {}),
    }),
    secrets: new WindowsSecrets(),
  };
}
