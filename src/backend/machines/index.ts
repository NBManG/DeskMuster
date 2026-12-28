import type { ComputerId, Flag, Load, Settings, Spec, StartFail } from '../../contract/index.ts';

export interface Agent { url: string; token: string }

export type SetupStage = 'read' | 'boot' | 'system' | 'desktop' | 'account' | 'copy' | 'install' | 'secure' | 'check';
export interface RemovedSettings { count: number; paths: string[] }
export interface UnsafeSetting { path: string; reason: 'owner' | 'path' | 'python' }
export interface Setup { stage: SetupStage; unsafe?: UnsafeSetting; removed?: RemovedSettings; addDesktop?: boolean; os?: string; users?: string[]; short?: number; host?: boolean; download?: { done: number; total: number }; unpack?: boolean }
export type SetupIssue = 'missing' | 'busy' | 'format' | 'chain' | 'encrypted' | 'root' | 'system' | 'desktop' | 'account'
  | 'changed' | 'path' | 'launch' | 'install' | 'secure' | 'check' | 'record' | 'compat' | 'runtime' | 'stopped' | 'timeout' | 'download-limit' | 'interrupted' | 'cancelled';

export type Removal = 'removed' | 'unknown' | Machine;
export interface Machine {
  setup?: Setup;
  own?: boolean;
  imported?: boolean;
  id: ComputerId;
  download?: { done: number; total: number };
  spec?: Spec;
  flag?: Flag;
  state: 'starting' | 'on' | 'off' | 'failed';
  why: StartFail | null;
  agent: Agent | null;
  pid: number | null;
}
export interface Display { width: number; height: number; scale: number }

export interface Machines {
  /** Reconnect to the keeper after a backend restart. Guests can reach only the relay port on the host. */
  connect(to: { relay: number }): Promise<Machine[]>;
  onChange: (machine: Machine) => void;
  create(want: { id: ComputerId; language?: Settings['language']; spec: Spec; display: Display; image: string | null; flag?: Flag }): Promise<void>;
  chooseUser(id: ComputerId, user: string): Promise<void>;
  start(id: ComputerId): Promise<void>;
  shutDown(id: ComputerId): Promise<void>;
  remove(id: ComputerId, failedImport?: boolean): Promise<Removal>;
  joinScreen(id: ComputerId, ticket: string): Promise<void>;
  setClipboard(id: ComputerId, text: string): Promise<boolean>;
  typeText(id: ComputerId, text: string): Promise<void>;
  onClipboard: (id: ComputerId, text: string) => void;
  memory(): Promise<{ total: number; free: number }>;
  load(only: ComputerId | null): Promise<Load>;
  close(): Promise<void>;
  detach(): void;
}

export class MachineError extends Error {
  readonly why: StartFail;
  readonly issue: SetupIssue | undefined;
  constructor(why: StartFail, detail = '', issue?: SetupIssue) { super(`machine: ${why} ${detail}`.trim()); this.why = why; this.issue = issue; }
}
