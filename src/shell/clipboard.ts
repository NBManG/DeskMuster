/**
 * Share the clipboard in both directions only while the user has control. The same rule applies to IME input.
 * This keeps passwords out of the guest and prevents AI actions from overwriting the host clipboard.
 */
import { createHash } from 'node:crypto';
import type { ComputerId, PasteResult, Reply, State } from '../contract/index.ts';

const MOST = 1_000_000;
/**
 * Older guest helpers need time for spreadsheets to release a previous selection.
 * We measured up to 68.5 ms normally and 183 ms with a 150 ms stall. Allow 300 ms.
 */
export const SETTLE = 300;
// Compare fingerprints without retaining clipboard contents.
const mark = (text: string) => createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex');

export interface ClipboardParts {
  state: () => State | null;
  focused: () => boolean;
  read: () => string | Promise<string>;
  write: (text: string) => void;
  send: (computer: ComputerId, text: string) => Promise<Reply>;
  type: (computer: ComputerId, text: string) => Promise<unknown>;
}

export class ClipboardGate {
  readonly #with: ClipboardParts;
  readonly #held = new Map<ComputerId, { pid: number; last: string; copied: boolean }>();
  constructor(parts: ClipboardParts) { this.#with = parts; }

  #pid(computer: ComputerId): number | null {
    const c = this.#with.state()?.computers.find((x) => x.id === computer);
    if (c?.state !== 'on' || c.control !== 'you') return null;
    return c.screen?.kind === 'live' ? c.screen.pid : 0;
  }
  /** Reset when users take over. The guest clipboard can change after they hand back control or restart the computer. */
  sync(): void {
    for (const [id, held] of this.#held) if (held.pid !== this.#pid(id)) this.#held.delete(id);
  }
  #open(computer: ComputerId) {
    const pid = this.#pid(computer);
    if (pid === null || !this.#with.focused()) return null;
    let held = this.#held.get(computer);
    if (held?.pid !== pid) this.#held.set(computer, held = { pid, last: '', copied: false });
    return held;
  }
  fromComputer({ computer, text }: { computer: ComputerId; text: string }): boolean {
    const held = this.#open(computer);
    if (!held || typeof text !== 'string' || !text || text.length > MOST) return false;
    this.#with.write(text);
    for (const other of this.#held.values()) if (other !== held) other.copied = false;
    this.#held.set(computer, { ...held, last: mark(text) });
    return true;
  }
  /** A guest copy may contain only an image. Check the host again after switching windows. */
  copied(computer: ComputerId): void { const held = this.#open(computer); if (held) held.copied = true; }
  blur(): void { for (const held of this.#held.values()) held.copied = false; }
  async type(computer: ComputerId, text: string): Promise<boolean> {
    if (typeof text !== 'string' || !text || text.length > 10_000 || !this.#open(computer)) return false;
    await this.#with.type(computer, text);
    return true;
  }
  /** Only send fresh host text to preserve formulas and formatting in the guest. */
  async paste(computer: ComputerId): Promise<PasteResult | 'new'> {
    const held = this.#open(computer);
    if (!held) return false;
    if (held.copied) return true;
    const text = await this.#with.read();
    // Ignore old replies if the user handed back control and took over again.
    if (this.#open(computer) !== held) return false;
    if (text.length > MOST) return 'paste-too-long';
    if (!text) return true;
    const now = mark(text);
    if (held.last === now) return true;
    // Ignore late confirmations after switching, retrying or copying again.
    const sending = { ...held, last: '' };
    this.#held.set(computer, sending);
    const reply = await this.#with.send(computer, text);
    if (!reply.ok) return false;
    if (!reply.set) await new Promise((ok) => setTimeout(ok, SETTLE));
    if (this.#open(computer) !== sending) return false;
    sending.last = now;
    return 'new';
  }
}
