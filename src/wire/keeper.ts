/**
 * The backend and keeper exchange newline-delimited JSON over a local named pipe.
 * Keep hello and close compatible so an updated backend can shut down an older keeper.
 */
import { createHash } from 'node:crypto';
import type { StartFail } from '../contract/index.ts';
import type { Machine, Machines, SetupIssue } from '../backend/machines/index.ts';

// A surviving pre-release keeper has no public image feed. Restart it before creating computers.
export const KEEPER = 6;
/** Only the current user can read keeper.json. The keeper removes it on exit. */
export interface KeeperAddress { v: number; token: string; pid: number }

type Args<K extends 'connect' | 'chooseUser' | 'create' | 'start' | 'shutDown' | 'remove' | 'joinScreen' | 'setClipboard' | 'typeText' | 'memory' | 'load' | 'close'> = Parameters<Machines[K]>;
export interface KeeperCalls {
  connect: Args<'connect'>; chooseUser: Args<'chooseUser'>; create: Args<'create'>; start: Args<'start'>; shutDown: Args<'shutDown'>; remove: Args<'remove'>;
  joinScreen: Args<'joinScreen'>; setClipboard: Args<'setClipboard'>; typeText: Args<'typeText'>; memory: Args<'memory'>; load: Args<'load'>; close: Args<'close'>;
}
export type ToKeeper = { hello: { v: number; token: string } } | { [K in keyof KeeperCalls]: { id: number; call: K; args: KeeperCalls[K] } }[keyof KeeperCalls];
export type FromKeeper =
  | { hello: { v: number; pid: number } }
  | { id: number; value: unknown }
  | { id: number; why: StartFail; detail: string; issue?: SetupIssue }
  | { changed: Machine }
  | { clipboard: { id: string; text: string } };

/** Binding the same pipe twice fails, enforcing one keeper per data directory. */
export function keeperPipe(dir: string): string {
  const name = `deskmuster-keeper-${createHash('sha256').update(process.platform === 'win32' ? dir.toLowerCase() : dir).digest('hex').slice(0, 24)}`;
  return process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : `\0${name}`;
}
