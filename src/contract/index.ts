/**
 * The UI talks to the shell through Bridge. The shell connects to the backend over authenticated loopback TCP.
 *
 * The backend sends error codes. Only the UI translates them. Preserve task and captain messages verbatim.
 */

/** Version 6 requires provider catalogs. Older backends cannot populate the model picker. */
export const PROTOCOL = 6;

export type ComputerId = string;
export type TaskId = string;
export type FileId = string;
export type ProviderId = string;
export type ModelId = string;

// State

/** A connection starts with a snapshot. Later updates contain only the fields that changed. */
export interface State {
  /** Non-null only in the demo backend. */
  demo: Demo | null;
  /** Blocks every task. */
  trouble: Trouble | null;
  /** Keep unsaved task changes in memory until the next successful write. */
  diskFull?: boolean;
  /** Absent in builds with no release feed. */
  updateStatus?: UpdateStatus;
  providers: Provider[];
  models: Record<Role, ModelId>;
  choices: Record<Role, Model[]>;
  /** Show the cached list for each provider until a refresh succeeds. */
  catalogs: Record<ProviderId, ModelCatalog>;
  /** GB. The other category includes Windows and other apps. */
  memory: { total: number; others: number };
  computers: Computer[];
  /** Array order is queue order. */
  tasks: Task[];
  /** Oldest cancellation first. Older records lack this field. */
  cancelled?: Task[];
  /** Latest captain message above the composer. */
  headline: Headline | null;
  thinking: boolean;
  talk: Message[];
  settings: Settings;
  /** Daily totals. Older backends omit this field. */
  usage?: { today: Spent | null; /** Remaining OpenRouter credit, if known and limited. */ credit: number | null;  memoryLow: boolean };
  /** Excludes tasks with no model calls. */
  spent?: Record<TaskId, Spent>;
}

// Usage

export interface Spent {
  /** Includes cached tokens. */
  in: number;
  cached: number;
  /** Includes reasoning tokens. */
  out: number;
  /** Null if no call has a known price. */
  usd: number | null;
  /** Includes estimates based on unit prices. */
  about: boolean;
  /** Some calls have no price and are excluded from the total. */
  unpriced: boolean;
  unpricedCalls?: number;
}
export interface UsageDay {
  /** Local date, YYYY-MM-DD. */
  date: string;
  all: Spent | null;
  /** Highest cost first. boss is the captain. gone covers deleted tasks. */
  rows: { who: 'boss' | 'gone' | { task: TaskId }; spent: Spent }[];
}
/** Sample only while visible. Percentages refer to the whole PC. Sizes are in GB and unknown values are null. */
export interface Load {
  cpu: number | null;
  /** Drive holding the computers. An empty name means no drive letter. */
  disk: { name: string; total: number; free: number };
  /** Memory in use inside the guest. */
  machines: { id: ComputerId; cpu: number | null; used: number | null; disk: number }[];
}
/** Seven days through today. Empty for a single computer. */
export interface Usage { days: UsageDay[]; load: Load | null }

export type Update = Partial<State>;
export type UpdateStatus = 'available' | 'retry' | 'restored' | 'interrupted' | 'off' | 'checking' | 'failed' | 'downloading' | 'ready' | 'current';

export type Role = 'boss' | 'hands';
export interface Model { id: ModelId; name: string }
export type ModelProbe = 'unknown' | 'checking' | 'pixels' | 'thousandths' | 'tools' | 'unsupported' | 'retry';
export interface ModelOption extends Model {
  upstream: string;
  manual: boolean;
  boss: boolean;
  hands: boolean;
  /** USD per million tokens. */
  usd: { in: number; out: number } | null;
  probe: ModelProbe;
}
export interface ModelCatalog {
  loading: boolean;
  error: 'key' | 'offline' | 'invalid' | null;
  models: ModelOption[];
}
export interface Provider {
  id: ProviderId;
  name: string;
  /** Masked for display. */
  key: string | null;
  state: 'none' | 'checking' | 'ok' | 'bad';
}

export type Trouble = { kind: 'key'; provider: ProviderId } | { kind: 'offline' } | { kind: 'model'; role: Role; first?: boolean };

export type Flag = 'teal' | 'ochre' | 'indigo' | 'moss' | 'plum' | 'slate';
export interface Spec { cores: number; memory: number; disk: number; apps: string[] }

export interface Computer {
  id: ComputerId;
  name: string;
  flag: Flag;
  /** Created from a user-supplied disk image. */
  own: boolean;
  spec: Spec;
  state: 'downloading' | 'starting' | 'on' | 'off' | 'failed';
  /** GB. A zero total means the manifest is still loading. */
  download: { done: number; total: number } | null;
  why: StartFail | null;
  control: 'ai' | 'paused' | 'you';
  turning?: Turning | null;
  task: TaskId | null;
  /** Elapsed milliseconds plus the time since the last start. A null start means paused. */
  clock: { spent: number; since: number | null } | null;
  screen: Screen | null;
  /** Fixed at creation in physical pixels. Omitted in demos. */
  pixels?: { width: number; height: number };
}

/** Show the reason for waiting after three seconds. */
export interface Turning { to: 'you' | 'paused' | 'ai' | 'go' | 'on'; waits: null | 'stopping' | 'giving' | 'acting' | 'answer' | 'memory' }

export type StartFail = 'no-virtualization' | 'no-disk' | 'missing' | 'no-image' | 'image' | 'guest-version' | 'network' | 'download' | 'unknown';

/**
 * Live frames travel outside State. Reconnect when the QEMU process ID changes.
 */
export type Screen =
  | { kind: 'still'; picture: string }
  /** Animated test feed for frame rate measurements. */
  | { kind: 'moving'; picture: string }
  | { kind: 'live'; pid: number };

export interface Task {
  /** Language of the request. Older tasks use the interface language. */
  language?: Settings['language'];
  /** Pause by call count if the unit price is unknown. */
  byCalls?: { calls: number; stop: number };
  id: TaskId;
  title: string;
  /** Original request shown when expanding a queued task. */
  brief: string;
  /** Cancelled tasks keep their last steps, files and screenshot in State.cancelled only. */
  state: 'queued' | 'working' | 'asking' | 'done' | 'cancelled';
  /** Setup installs the guest components on an imported disk. */
  kind: 'work' | 'setup';
  /** Null means the first available computer. */
  computer: ComputerId | null;
  /** The task that must finish first. */
  waitsFor: { task: TaskId; name: string } | null;
  line: string;
  steps: Step[];
  files: TaskFile[];
  /** Older records always produce files. */
  leaves?: ('file' | 'deed' | 'answer')[];
  rules: string[];
  /** Only for ongoing tasks. */
  steady?: Steady;
  question: Question | null;
  redo: 'restarted' | 'moved' | null;
  /** Restart from scratch on launch. Never set after payment, sending, or while awaiting a decision. */
  redoes?: boolean;
  /** Active milliseconds. Do not estimate for older records. */
  elapsed?: number;
  finishedAt: number | null;
  result: { /** Keep omissions recorded by the host even if the guest reports success. omittedInAnswer avoids repeating them. */ omitted?: string; /** Already in the answer. */ omittedInAnswer?: boolean; /** Other missing steps or files. */ also?: string; stopped?: boolean; summary: string; preview: string; look: 'page' | 'flat' | 'stack'; flag: Flag; /** Items the captain could not verify. */ unsure?: Unsure | null; /** User accepted an unverified result. */ accepted?: boolean; /** Final screen, also the preview for tasks without files. */ screen?: string; /** Full guest answer. */ answer?: string | null; /** No review. */ plain?: boolean; /** Retain the computer name after removal. */ where?: string | null } | null;
}
/** Include earlier sessions in elapsed time and captain reviews in the cost. */
export interface Steady { until: string; trips: number; before: number; far: string; looked: { at: number; said: string } | null; /** Spend and next checkpoint. */ usd: number; stopAt: number; /** Latest activity and action count, sampled every few seconds. */ now?: string; did?: number }
/** Zero-based indices of unverified requirements. */
export interface Unsure { what: string; rules: number[] }

export interface Step {
  text: string;
  state: 'todo' | 'doing' | 'done' | 'sent-back' | 'asking';
  note: string | null;
}

export interface TaskFile {
  id: FileId;
  name: string;
  kind: FileKind;
  state: 'writing' | 'fixing' | 'unfinished' | 'ready';
}
export type FileKind = 'doc' | 'sheet' | 'image';

export interface Question {
  /** Ask before repeating a task that may already have submitted something. */
  kind: 'ask' | 'failed' | 'again' | 'limit';
  text: string;
  command?: string;
  /** Only questions use these choices. Other prompts use retry and cancel. */
  options: string[];
}

export interface Headline { text: string; /** Briefly highlight this task. */ about: TaskId | null }
export interface Message {
  id: string;
  from: 'user' | 'boss';
  text: string;
  /** Computer addressed directly by the user. */
  to: ComputerId | null;
  asks: TaskId | null;
  /** Keep the original message. Fold the receipt only when its card is visible. */
  at?: number;
  files?: Attachment[];
  cards?: TaskId[];
  skip?: number;
  folded?: TaskId[];
  questionFor?: TaskId;
  answerFor?: TaskId;
}

export interface Settings { language: 'zh' | 'en'; theme: 'system' | 'light' | 'dark'; autoUpdate: boolean }

// Commands

/** Results arrive through State. */
export interface Calls {
  /** The shell assigns file IDs to both picked and dropped attachments. */
  tell: { text: string; to: ComputerId | null; task: TaskId | null; files: Attachment[] };
  answer: { task: TaskId; text: string };
  assign: { task: TaskId; computer: ComputerId | null };
  promote: { task: TaskId };
  cancel: { task: TaskId };
  retry: { task: TaskId };
  takeOver: { computer: ComputerId };
  handBack: { computer: ComputerId };
  pause: { computer: ComputerId };
  resume: { computer: ComputerId };
  createComputers: { name: string; flag: Flag; count: number; spec: Spec; image: OwnImage | null };
  start: { computer: ComputerId };
  shutDown: { computer: ComputerId };
  remove: { computer: ComputerId };
  /** Only user input crosses this boundary unmasked. */
  setKey: { provider: ProviderId; key: string };
  refreshModels: { provider?: ProviderId };
  addModel: { provider: ProviderId; name: string };
  removeModel: { model: ModelId };
  setModel: { role: Role; model: ModelId };
  setSettings: Partial<Settings>;
  checkAgain: Record<string, never>;
  /** Sample on opening the creation dialog or returning to the app. */
  measure: Record<string, never>;
  /** Demo only. Select a scene or advance the clock. */
  demo: { scene: Scene } | { advance: number };
}
export type CallName = keyof Calls;

export interface Attachment { id: FileId; name: string; kind: FileKind }
export interface PickedFiles { files: Attachment[]; fail: Fail | null }
export interface OwnImage { file: PickedImage }
export interface PickedImage { id: FileId; name: string; size: number; folder: string }


export type Fail = FailCode | { tooBig: string[]; also?: FailCode };
export type FailCode =
  | 'model-router' | 'model-name' | 'model-used' | 'model-key' | 'model-tools' | 'model-vision' | 'model-retry'
  | 'folder' | 'unreadable' | 'bad-name' | 'no-computer' | 'no-provider' | 'no-model' | 'no-file'
  | 'paste' | 'paste-too-long' | 'not-found' | 'not-now' | 'no-memory' | 'no-measure' | 'cannot-open' | 'too-many' | 'bad-image' | 'demo' | 'no-room' | 'no-link' | 'too-long' | 'unknown';

export const MOST_TEXT = 50_000;
export const MOST_FILE_BYTES = 200_000_000;
export type PasteResult = boolean | 'paste-too-long';
/** Paths stay in the shell. Report set only after the guest confirms the clipboard change. */
export type Reply = { ok: true; model?: ModelId; path?: string; set?: true; usage?: Usage } | { ok: false; why: Fail };

// UI and shell

export type Link = 'connecting' | 'up' | 'lost' | 'incompatible';

export interface LiveView {
  /** Reconnect after QEMU restarts. */
  change(pid: number): void;
  /** Forward input only while the user has control. */
  control(yes: boolean): void;
  detach(): void;
}

/** The only API exposed to the renderer as window.deskmuster. */
export interface Bridge {
  language: Settings['language'];
  version: string;
  /** The first notification is always a full snapshot. */
  onUpdate(got: (update: Update) => void): () => void;
  onLink(got: (link: Link) => void): () => void;
  call<K extends CallName>(name: K, args: Calls[K]): Promise<Reply>;
  /** The UI gets file names, never paths. */
  pickFiles(): Promise<PickedFiles>;
  onDrop(got: (picked: PickedFiles) => void): () => void;
  pickImage(): Promise<PickedImage | null>;
  /** Null if the user cancels the folder picker. */
  saveFiles(files: FileId[]): Promise<Reply | null>;
  openWeb(url: string): Promise<Reply | null>;
  openFile(file: FileId): Promise<Reply>;
  /** Returns null when the window is hidden or the backend is disconnected. */
  usage(computer: ComputerId | null, part?: keyof Usage): Promise<Usage | null>;
  copyText(text: string): void;
  /**
// Calling again moves the same stream to another box. Report physical pixels on connection and resize.
   */
  showScreen(box: HTMLElement, computer: ComputerId, pid: number, onSize: (width: number, height: number) => void, onPaste?: (result: PasteResult) => void): LiveView;
  setTone(tone: { dimmed: boolean }): void;
  /** Show the window only after its first frame. */
  ready(): void;
  /** The user chose Quit from the tray with unfinished tasks. */
  onQuitAsked(got: () => void): () => void;
  quit(): void;
}

// Shell and backend

/** Reject these commands from the renderer. */
export interface ShellCalls {
  /** The user explicitly chose this file. */
  grant: { id: FileId; path: string };
  save: { files: FileId[]; folder: string };
  /** Return the path of a copy in Reply.path. */
  open: { file: FileId };
  usage: { computer: ComputerId | null; part?: keyof Usage };
  /** Use the primary display size in physical pixels at creation. */
  display: { width: number; height: number };
  /** Pass the first socket ticket to QEMU as opaque base64. */
  joinScreen: { computer: ComputerId; ticket: string };
  /** Only during take over. */
  setClipboard: { computer: ComputerId; text: string };
  typeText: { computer: ComputerId; text: string };
  /** Stop all computers before exiting. */
  quit: Record<string, never>;
}

/** One JSON message per line. */
export type ToBackend =
  | { hello: { protocol: number; token: string } }
  | { id: number; call: CallName | keyof ShellCalls | 'ping'; args: unknown };
export type FromBackend =
  /** The shell maps this directory to app://media/. */
  | { hello: { protocol: number; pid: number; media: string } }
  | { update: Update }
  | { clipboard: { computer: ComputerId; text: string } }
  | { id: number; reply: Reply };

/** The backend writes backend.json for the current user only. */
export interface Address { protocol: number; port: number; token: string; pid: number }

// Demo

export type Scene =
  | 'first' | 'idle' | 'run' | 'four' | 'six' | 'many' | 'boot' | 'done'
  | 'bad-key' | 'offline' | 'no-start' | 'task-failed' | 'no-memory' | 'low-credit' | 'downloading';
export interface Demo { scene: Scene; sample: { text: string; file: Attachment; image: PickedImage } }
