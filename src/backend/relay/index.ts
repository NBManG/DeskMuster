import type { ListResult } from './catalog.ts';
import type { Verdict } from './probe.ts';
import type { Route } from './relay.ts';
import type { ModelId, ProviderId, Spent } from '../../contract/index.ts';

/** Only the relay holds provider credentials. Guests and the captain get temporary tokens. */
export interface Relay {
  listen(port: number | null): Promise<number>;
  setKey(provider: ProviderId, key: string | null): void;
  check(provider: ProviderId, key?: string): Promise<'ok' | 'bad' | 'offline'>;
  setRoutes(find: (id: ModelId) => Route | undefined): void;
  listModels(provider: ProviderId): Promise<ListResult>;
  probeModel(model: ModelId, image: boolean): Promise<Verdict>;
  /** Reissuing a token invalidates the old one. Limits include earlier usage by this holder across restarts. */
  issue(grant: { holder: string; model: ModelId; calls: number; usd: number; keep?: boolean }): string;
  /** Updating a limit leaves the active token valid. */
  raise(holder: string, most: { calls: number; usd: number }): void;
  revoke(holder: string): void;
  used(holder: string): Used;
  spent(holder: string): Spent | null;
  day(date: string): ReadonlyMap<string, Spent>;
  credit(): number | null;
  askCredit(): Promise<void>;
  kept(): string[];
  /** A shared provider failure pauses all tasks. A null event signals recovery. */
  onTrouble: (trouble: { kind: 'key'; provider: ProviderId } | { kind: 'offline' } | null) => void;
  close(keep: boolean): void;
}
export interface Used {
  calls: number;
  usd: number;
  estimated?: { calls: number; usd: number };
  refused?: number;
  unpriced: number;
  over: 'calls' | 'usd' | 'total' | null;
}
