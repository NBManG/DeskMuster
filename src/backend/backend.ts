import type { CallName, Calls, ComputerId, FileId, Reply, State, Update, Usage } from '../contract/index.ts';

/** The server uses the same interface for the demo and real backends. */
export interface Backend {
  readonly state: State;
  readonly media: string;
  onUpdate: (update: Update) => void;
  call<K extends CallName>(name: K, args: Calls[K]): Reply | Promise<Reply>;
  grant(id: FileId, path: string): void;
  save(files: FileId[], folder: string): Reply | Promise<Reply>;
  open?(file: FileId): Promise<Reply>;
  joinScreen?(id: ComputerId, ticket: string): Promise<Reply>;
  setClipboard?(id: ComputerId, text: string): Promise<Reply>;
  typeText?(id: ComputerId, text: string): Promise<Reply>;
  usage(id: ComputerId | null, part?: keyof Usage): Usage | Promise<Usage>;
  display?(size: { width: number; height: number }): void;
  onClipboard?: (computer: ComputerId, text: string) => void;
  close(how: 'quit' | 'signal'): void | Promise<void>;
}
