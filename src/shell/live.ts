/**
 * The preload script renders QEMU frames and forwards input.
 *
 * native/screen.node reads shared memory directly. WebGL draws the frames.
 * A closed shadow root keeps the canvas, pixels and native module out of page scripts.
 *
 * Move the same canvas between views. Reconnect only when QEMU restarts with a new PID.
 */
import type { ComputerId, LiveView, PasteResult } from '../contract/index.ts';
import { KEYS } from './keys.ts';

/** native/screen.c */
export interface Native {
  open(pid: number): { id: number; main: Uint8Array; listen: Uint8Array };
  attach(id: number, wake: () => void, listen: ArrayBuffer): void;
  /** [x, y, width, height, frames, full width, full height, connected]. Width 0 means no change and -1 means the buffer is too small. */
  take(id: number, into: ArrayBuffer): [number, number, number, number, number, number, number, 0 | 1 | 2] | null;
  cursor(id: number): Cursor | null;
  key(id: number, code: number, down: boolean): void;
  pointer(id: number, x: number, y: number): void;
  button(id: number, which: number, down: boolean): void;
  pace(id: number, ms: number): void;
  close(id: number): void;
}
interface Cursor { x: number; y: number; on: number; w?: number; h?: number; hx?: number; hy?: number; data?: Uint8Array }

export interface LiveParts {
  native: Native;
  /** Pass the display socket to QEMU. */
  join(computer: ComputerId, ticket: string): Promise<boolean>;
  type(computer: ComputerId, text: string): Promise<boolean>;
  copied(computer: ComputerId): void;
  /** False skips V. A fresh clipboard transfer needs a longer delay after V. */
  paste(computer: ComputerId): Promise<PasteResult | 'new'>;
}

/** Throttle thumbnails to about 30 fps and hidden screens to 1 fps to save memory bandwidth. */
const TILE = 30, UNSEEN = 1000;
const REAL_WIDTH = 1280;
const BUTTONS = [0, 1, 2, 5, 6];
const WHEEL_UP = 3, WHEEL_DOWN = 4;
const inputLine = () => ({
  line: Promise.resolve(), waiting: 0, last: null as From, clicks: 0, skip: false, stop: null as (() => void) | null,
});
/** Replace the canvas if the browser takes too long to restore the context. */
const RESTORE = 3000;

/**
 * After V, the guest app still has to fetch the new clipboard contents.
 * Later keystrokes can arrive first. In address bar tests, 20 ms still lost a race.
 * Delays of 50 ms or more worked. Allow 250 ms for slower guests.
 */
export const TAKEN = 250;
/** Keyboard and mouse interrupts can arrive out of order. Pause when the queue switches devices. */
const APART = 40;
/** Auto-repeat uses null so it does not count as a device switch. */
type From = 'keys' | 'mouse' | 'words' | null;

const VERTEX = `#version 300 es
out vec2 v; void main() { vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1); v = vec2(p.x, 1. - p.y); gl_Position = vec4(p * 2. - 1., 0, 1); }`;
/** Average four samples to reduce text shimmer. At native size the offsets are zero. */
const FRAGMENT = `#version 300 es
precision highp float; in vec2 v; uniform sampler2D t; uniform vec2 s; out vec4 c;
void main() { c = vec4(s.x == 0. ? texture(t, v).bgr : (texture(t, v + s).bgr + texture(t, v - s).bgr + texture(t, v + vec2(s.x, -s.y)).bgr + texture(t, v + vec2(-s.x, s.y)).bgr) / 4., 1); }`;
const CSS = `:host { all: initial; position: absolute; inset: 0; display: block; overflow: hidden }
canvas { position: absolute; left: 0; top: 0; display: block; touch-action: none; visibility: hidden }
img { position: absolute; left: 0; top: 0; transform-origin: 0 0; pointer-events: none; display: none }
textarea { position: absolute; width: 1px; height: 1em; padding: 0; border: 0; outline: 0; resize: none; opacity: 0; pointer-events: none; font: 16px/1.4 sans-serif }`;

export class LiveScreens {
  readonly #with: LiveParts;
  readonly #all = new Map<ComputerId, LiveScreen>();
  constructor(parts: LiveParts) {
    this.#with = parts;
    document.addEventListener('visibilitychange', () => { for (const s of this.#all.values()) s.paced(); });
  }
  /** Only expose these methods to the page. */
  attach(box: HTMLElement, computer: ComputerId, pid: number, onSize: (width: number, height: number) => void, onPaste?: (result: PasteResult) => void): LiveView {
    let screen = this.#all.get(computer);
    if (!screen) this.#all.set(computer, screen = new LiveScreen(computer, this.#with, () => this.#all.delete(computer)));
    const at = screen.show(box, pid, onSize, onPaste);
    return { change: (now) => { at.change(now); }, control: (yes) => { at.control(yes); }, detach: () => { at.detach(); } };
  }
  /** Instrumentation only. */
  get(computer: ComputerId): LiveScreen | undefined { return this.#all.get(computer); }
}

export class LiveScreen {
  readonly computer: ComputerId;
  readonly #with: LiveParts;
  readonly #forget: () => void;
  readonly #host = document.createElement('div');
  #canvas = document.createElement('canvas');
  readonly #arrow = new Image();
  readonly #ime = document.createElement('textarea');
  #g: WebGL2RenderingContext;
  #step: WebGLUniformLocation | null = null;
  #restore: ReturnType<typeof setTimeout> | undefined;
  /** Never restore a context we released ourselves. */
  #gone = false;
  #texture: WebGLTexture | null = null;

  #box: HTMLElement | null = null;
  #onPaste: ((result: PasteResult) => void) | undefined;
  #onSize: (width: number, height: number) => void = () => {};
  // Panning can change visibility without resizing. Keep the last frame ready for the next reveal.
  readonly #visible = new MutationObserver(() => this.paced());
  readonly #seen = new ResizeObserver(() => { this.#fit(); this.#draw(); });
  #settled: ReturnType<typeof setTimeout> | undefined;
  #left: ReturnType<typeof setTimeout> | undefined;
  #again: ReturnType<typeof setTimeout> | undefined;

  #pid = 0;
  #id: number | null = null;
  #try = 0;
  #trying = false;
  #running = false;
  #buffer = new ArrayBuffer(2560 * 1440 * 4);
  #pixels = new Uint8Array(this.#buffer);
  #w = 0; #h = 0; #k = 1;
  #yours = false;
  #hover = false;
  #at: Cursor | null = null;
  #hot: [number, number] = [0, 0];
  readonly #down = new Set<number>();
  readonly #held = new Set<number>();
  #keys = inputLine();
  /** Last position sent in guest pixels. */
  #spot: [number, number] = [0, 0];
  readonly #mouseUp = (e: MouseEvent) => {
    const b = BUTTONS[e.button], [x, y] = this.#spot, queued = this.#keys.waiting > 0;
    if (b === undefined) return;
    this.#after('mouse', () => {
      const n = this.#id, { native } = this.#with;
      if (!this.#held.delete(b) || n === null) return;
      if (queued) native.pointer(n, x, y); // Replay the release position if the pointer moved while waiting.
      native.button(n, b, false);
      if (queued) native.pointer(n, ...this.#spot);
    });
  };
  watch: ((pixels: Uint8Array, width: number, height: number, now: number) => void) | null = null;

  constructor(computer: ComputerId, parts: LiveParts, forget: () => void) {
    this.computer = computer; this.#with = parts; this.#forget = forget;
    this.#host.className = 'pix';
    const root = this.#host.attachShadow({ mode: 'closed' });
    const style = new CSSStyleSheet();
    style.replaceSync(CSS);
    root.adoptedStyleSheets = [style];
    this.#ime.spellcheck = false; this.#ime.autocomplete = 'off'; this.#ime.tabIndex = -1; this.#ime.setAttribute('aria-hidden', 'true');
    root.append(this.#canvas, this.#arrow, this.#ime);
    this.#g = LiveScreen.#context(this.#canvas) as WebGL2RenderingContext;
    this.#prepare(); this.#watchOver();
    this.#listen();
  }

  // Canvas

  static #context(canvas: HTMLCanvasElement) { return canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'low-power' }); }
  #prepare(): void {
    const g = this.#g, program = g.createProgram();
    for (const [kind, source] of [[g.VERTEX_SHADER, VERTEX], [g.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = g.createShader(kind) as WebGLShader;
      g.shaderSource(shader, source); g.compileShader(shader); g.attachShader(program, shader);
    }
    g.linkProgram(program); g.useProgram(program);
    this.#step = g.getUniformLocation(program, 's');
  }
  #room(W: number, H: number): void {
    const g = this.#g;
    g.deleteTexture(this.#texture); this.#texture = g.createTexture(); g.bindTexture(g.TEXTURE_2D, this.#texture);
    g.texStorage2D(g.TEXTURE_2D, 1, g.RGBA8, W, H);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE); g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
    g.pixelStorei(g.UNPACK_ROW_LENGTH, W);
  }
  /**
   * A driver reset or GPU crash can wipe the canvas. Give the browser time to restore it.
   * Uploads during context loss have no effect. Replay the full frame on recovery.
   */
  #watchOver(): void {
    const canvas = this.#canvas;
    canvas.addEventListener('webglcontextlost', (e) => { if (this.#gone || canvas !== this.#canvas) return; e.preventDefault(); this.#replaceLater(); }); // Allow the browser to restore the context.
    canvas.addEventListener('webglcontextrestored', () => { if (canvas === this.#canvas) { clearTimeout(this.#restore); this.#revive(); } });
  }
  #replaceLater(): void {
    clearTimeout(this.#restore);
    this.#restore = setTimeout(() => {
      const old = this.#canvas, canvas = document.createElement('canvas'), g = LiveScreen.#context(canvas);
      if (!g || g.isContextLost()) { this.#replaceLater(); return; } // The GPU is still unavailable.
      canvas.width = old.width; canvas.height = old.height; canvas.style.cssText = old.style.cssText;
      this.#canvas = canvas; this.#g = g; this.#hover = false;
      old.replaceWith(canvas); this.#watchOver(); this.#aim(canvas); this.#revive();
    }, RESTORE);
  }
  /** Redraw the cached frame even if the guest has stopped updating. */
  #revive(): void {
    const g = this.#g, W = this.#w, H = this.#h;
    this.#texture = null; this.#prepare();
    if (!W) return;
    this.#room(W, H); g.viewport(0, 0, this.#canvas.width, this.#canvas.height);
    g.texSubImage2D(g.TEXTURE_2D, 0, 0, 0, W, H, g.RGBA, g.UNSIGNED_BYTE, this.#pixels);
    this.#fit(); this.#draw(); this.#own();
  }

  // Placement

  show(box: HTMLElement, pid: number, onSize: (width: number, height: number) => void, onPaste?: (result: PasteResult) => void) {
    clearTimeout(this.#left);
    if (this.#box) this.#seen.unobserve(this.#box);
    this.#control(false);
    this.#box = box; this.#onSize = onSize; this.#onPaste = onPaste;
    box.replaceChildren(this.#host);
    this.#seen.observe(box);
    this.#visible.disconnect();
    const tile = box.closest('.pc');
    if (tile) this.#visible.observe(tile, { attributes: true, attributeFilter: ['inert'] });
    if (this.#w >= REAL_WIDTH) onSize(this.#w, this.#h);
    this.#fit(); this.#draw(); // Draw in the same frame to avoid a flash when switching views.
    this.#connect(pid);
    this.paced();
    const mine = () => this.#box === box;
    return {
      change: (now: number) => { if (mine()) this.#connect(now); },
      control: (yes: boolean) => { if (mine()) this.#control(yes); },
      detach: () => {
        if (!mine()) return; // The canvas moved to another container.
        this.#control(false);
        this.#visible.disconnect();
        this.#seen.unobserve(box); this.#box = null; this.#host.remove();
        this.paced();
        // Keep the connection through a short visit to Settings.
        this.#left = setTimeout(() => {
          window.removeEventListener('mouseup', this.#mouseUp);
          this.#hangUp(); this.#gone = true; clearTimeout(this.#restore); this.#g.getExtension('WEBGL_lose_context')?.loseContext(); this.#forget();
        }, 60_000);
      },
    };
  }

  /** Shrink to fit and align to physical pixels to keep text sharp. */
  #fit(): void {
    if (!this.#box || !this.#w) return;
    const d = devicePixelRatio, W = this.#box.clientWidth * d, H = this.#box.clientHeight * d;
    if (!W || !H) return;
    let k = Math.min(1, W / this.#w, H / this.#h);
    if (k > .996) k = 1; // Crop a few pixels to avoid blurring the entire screen.
    const w = Math.round(this.#w * k), h = Math.round(this.#h * k), c = this.#canvas, g = this.#g;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; g.viewport(0, 0, w, h); }
    this.#k = k;
    const how = k === 1 ? g.NEAREST : g.LINEAR;
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, how); g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, how);
    g.uniform2f(this.#step, k === 1 ? 0 : .25 / w, k === 1 ? 0 : .25 / h);
    Object.assign(c.style, { width: `${w / d}px`, height: `${h / d}px` });
    this.#align();
    clearTimeout(this.#settled);
    this.#settled = setTimeout(() => { this.#align(); }, 260); // Realign after the zoom animation.
    this.paced();
  }
  #align(): void {
    const box = this.#box;
    if (!box) return;
    const d = devicePixelRatio, at = box.getBoundingClientRect(), moving = Math.abs(at.width - box.clientWidth) > .5;
    const put = (edge: number, room: number, size: number) => {
      const middle = Math.max(0, (room - size / d) / 2);
      return moving ? middle : Math.round((edge + middle) * d) / d - edge;
    };
    this.#left0 = put(at.left, box.clientWidth, this.#canvas.width); this.#top0 = put(at.top, box.clientHeight, this.#canvas.height);
    this.#canvas.style.transform = `translate(${this.#left0}px,${this.#top0}px)`;
    this.#place();
  }
  #left0 = 0; #top0 = 0;

  paced(): void {
    if (this.#id === null) return;
    const unseen = !this.#box || document.hidden || !!this.#box.closest('[inert]');
    this.#with.native.pace(this.#id, unseen ? UNSEEN : this.#k < .6 ? TILE : 0);
  }

  // Connection and rendering

  #connect(pid: number): void {
    if (pid === this.#pid && (this.#id !== null || this.#trying)) return;
    if (pid !== this.#pid) this.#hangUp();
    this.#pid = pid;
    clearTimeout(this.#again);
    const turn = ++this.#try, { native } = this.#with;
    const later = () => { if (turn === this.#try && this.#box) this.#again = setTimeout(() => { this.#connect(this.#pid); }, 1000); };
    let made: ReturnType<Native['open']>;
    this.#trying = true;
    try { made = native.open(pid); } catch { this.#trying = false; later(); return; } // The process may have exited before we attached.
    void this.#with.join(this.computer, Buffer.from(made.main).toString('base64')).catch(() => false).then((joined) => {
      if (turn === this.#try) this.#trying = false;
      if (!joined || turn !== this.#try) { native.close(made.id); later(); return; }
      this.#id = made.id;
      native.attach(made.id, () => { this.#wake(); }, new Uint8Array(made.listen).buffer);
      this.paced(); this.#wake();
    });
  }
  #hangUp(): void {
    this.#try++;
    this.#trying = false;
    clearTimeout(this.#again);
    this.#release();
    if (this.#id !== null) this.#with.native.close(this.#id);
    this.#id = null; this.#pid = 0; this.#at = null; this.#place();
  }
  #wake(): void { if (!this.#running && this.#id !== null) { this.#running = true; requestAnimationFrame(this.#tick); } }

  readonly #tick = (now: number): void => {
    const { native } = this.#with, id = this.#id;
    if (id === null) { this.#running = false; return; }
    let got = native.take(id, this.#buffer);
    if (got?.[2] === -1) {
      this.#buffer = new ArrayBuffer(got[5] * got[6] * 4); this.#pixels = new Uint8Array(this.#buffer);
      got = native.take(id, this.#buffer);
    }
    const arrow = native.cursor(id);
    if (arrow) this.#point(arrow);
    if (!got || got[2] <= 0) {
      this.#running = false;
      if (got?.[7] === 0) { // Retry while QEMU still has the same PID.
        const pid = this.#pid;
        this.#hangUp();
        if (this.#box) this.#again = setTimeout(() => { if (!this.#pid && this.#box) this.#connect(pid); }, 1000);
      }
      return;
    }
    const [x, y, w, h, , W, H] = got, g = this.#g;
    const fresh = W !== this.#w || H !== this.#h;
    if (fresh) {
      this.#w = W; this.#h = H;
      // Hide the initial 640x480 QEMU prompt until the guest draws its own screen.
      if (W !== 640 || H !== 480) this.#canvas.style.visibility = 'visible';
      this.#room(W, H);
      this.#fit();
      if (W >= REAL_WIDTH) this.#onSize(W, H);
    }
    g.pixelStorei(g.UNPACK_SKIP_PIXELS, x); g.pixelStorei(g.UNPACK_SKIP_ROWS, y);
    g.texSubImage2D(g.TEXTURE_2D, 0, x, y, w, h, g.RGBA, g.UNSIGNED_BYTE, this.#pixels);
    this.#draw();
    this.watch?.(this.#pixels, W, H, now);
    requestAnimationFrame(this.#tick);
  };
  #draw(): void { if (this.#w) this.#g.drawArrays(this.#g.TRIANGLE_STRIP, 0, 4); }

  // Cursor

  #point(c: Cursor): void {
    if (c.data && c.w && c.h) {
      const picture = document.createElement('canvas'); picture.width = c.w; picture.height = c.h;
      const from = c.data, to = new Uint8ClampedArray(c.w * c.h * 4);
      for (let i = 0; i < to.length; i += 4) { // Convert premultiplied BGRA for the browser.
        const a = from[i + 3] as number, k = a ? 255 / a : 0;
        to[i] = (from[i + 2] as number) * k; to[i + 1] = (from[i + 1] as number) * k; to[i + 2] = (from[i] as number) * k; to[i + 3] = a;
      }
      picture.getContext('2d')?.putImageData(new ImageData(to, c.w, c.h), 0, 0);
      this.#arrow.src = picture.toDataURL();
      this.#hot = [c.hx ?? 0, c.hy ?? 0];
      this.#own();
    }
    this.#at = c; this.#place();
  }
  /** Use the guest cursor as the system pointer over the screen. */
  #own(): void {
    const d = devicePixelRatio;
    this.#canvas.style.cursor = this.#yours && this.#arrow.src ? `image-set(url(${this.#arrow.src}) ${d}x) ${Math.round(this.#hot[0] / d)} ${Math.round(this.#hot[1] / d)}, default` : 'default';
  }
  /** Draw the guest cursor elsewhere so the user can follow the AI. */
  #place(): void {
    const at = this.#at, k = this.#k / devicePixelRatio, show = at !== null && at.on !== 0 && !!this.#arrow.src && !(this.#yours && this.#hover);
    this.#arrow.style.display = show ? 'block' : 'none';
    // QEMU reports the top left corner. Keep the cursor legible in thumbnails.
    if (show) { const size = Math.max(this.#k, .5) / devicePixelRatio; this.#arrow.style.transform = `translate(${this.#left0 + (at.x + this.#hot[0]) * k - this.#hot[0] * size}px,${this.#top0 + (at.y + this.#hot[1]) * k - this.#hot[1] * size}px) scale(${size})`; }
  }

  // Keyboard and mouse

  #control(yes: boolean): void {
    if (yes === this.#yours) return;
    if (!yes) this.#release();
    this.#yours = yes;
    if (yes) this.#ime.focus({ preventScroll: true }); else this.#ime.blur();
    this.#own(); this.#place();
  }
  /** Release held keys to prevent stuck input in the guest. */
  #release(): void {
    const old = this.#keys;
    this.#keys = inputLine(); // Drop queued input on blur.
    old.stop?.();
    const id = this.#id;
    if (id !== null) { for (const k of this.#down) this.#with.native.key(id, k, false); for (const b of this.#held) this.#with.native.button(id, b, false); }
    this.#down.clear(); this.#held.clear();
  }

  #after(from: From, does: () => unknown, slow = false): void {
    const keys = this.#keys;
    if (!keys.waiting && !slow) { does(); return; }
    if (!keys.waiting++) keys.last = null;
    keys.line = keys.line.then(async () => {
      if (from && keys.last && from !== keys.last) await new Promise((ok) => setTimeout(ok, APART));
      keys.last = from ?? keys.last;
      if (keys === this.#keys) await does(); // Control may have changed hands while we waited.
    }).then(() => {}, () => {}).then(() => { keys.waiting--; });
  }
  /** Only clicks and scrolling interrupt a paste. */
  #click(does: () => void): void {
    const keys = this.#keys;
    keys.clicks++;
    keys.stop?.();
    this.#after('mouse', () => {
      keys.clicks--;
      const id = this.#id;
      if (!keys.skip || id === null) { does(); return; }
      keys.skip = false;
      // Temporarily release modifiers for the interrupting event. Earlier keyups have already updated #down.
      const held = [...this.#down].filter(k => [KEYS.ControlLeft, KEYS.ControlRight, KEYS.ShiftLeft, KEYS.ShiftRight].includes(k));
      for (const k of held) this.#with.native.key(id, k, false);
      try { does(); } finally { for (const k of held) this.#with.native.key(id, k, true); }
    });
  }

  /** Bind pointer events separately because the canvas can be replaced. */
  #aim(canvas: HTMLCanvasElement): void {
    const { native } = this.#with, ime = this.#ime, id = () => this.#yours ? this.#id : null;
    // QEMU rounds down when mapping 0..32767 to pixels. Offset by one to avoid landing on the previous pixel.
    const aim = (e: MouseEvent) => {
      const at = (offset: number, size: number, whole: number) => Math.max(0, Math.min(whole - 1, Math.floor(offset / size * whole) + 1));
      this.#spot = [at(e.offsetX, canvas.clientWidth, this.#w), at(e.offsetY, canvas.clientHeight, this.#h)];
    };
    canvas.addEventListener('pointermove', (e) => { const n = id(); if (n !== null && this.#w) { aim(e); native.pointer(n, ...this.#spot); } });
    canvas.addEventListener('pointerenter', () => { this.#hover = true; this.#place(); });
    canvas.addEventListener('pointerleave', () => { this.#hover = false; this.#place(); });
    canvas.addEventListener('pointerdown', (e) => { if (id() !== null) canvas.setPointerCapture(e.pointerId); }); // Keep dragging outside the screen.
    canvas.addEventListener('mousedown', (e) => {
      const b = BUTTONS[e.button];
      if (id() === null || b === undefined) return;
      e.preventDefault(); ime.focus({ preventScroll: true });
      aim(e);
      const [x, y] = this.#spot;
      this.#click(() => { const now = id(); if (now !== null) { native.pointer(now, x, y); native.button(now, b, true); this.#held.add(b); } });
      ime.style.transform = `translate(${this.#left0 + e.offsetX}px,${this.#top0 + e.offsetY}px)`; // Position the IME candidate window at the pointer.
    });
    canvas.addEventListener('contextmenu', (e) => { e.preventDefault(); });
    let turned = 0;
    canvas.addEventListener('wheel', (e) => {
      if (id() === null) return;
      e.preventDefault();
      turned += e.deltaMode ? e.deltaY * 40 : e.deltaY;
      while (Math.abs(turned) >= 50) {
        const b = turned > 0 ? WHEEL_DOWN : WHEEL_UP;
        // Queue scrolling until the guest releases Ctrl after a paste, or it may zoom instead.
        this.#click(() => { const now = id(); if (now !== null) { native.button(now, b, true); native.button(now, b, false); } });
        turned -= Math.sign(turned) * 100; if (Math.abs(turned) <= 50) turned = 0;
      }
    }, { passive: false });
  }
  #listen(): void {
    this.#aim(this.#canvas);
    const { native, type, paste, copied } = this.#with, ime = this.#ime;
    const id = () => this.#yours ? this.#id : null;
    window.addEventListener('mouseup', this.#mouseUp);
    const press = (k: number) => { const n = id(); if (n !== null) { this.#down.add(k); native.key(n, k, true); } };
    const release = (k: number) => { if (this.#down.delete(k) && this.#id !== null) native.key(this.#id, k, false); };
    // Preserve input order while waiting for the guest. After a click and a half-second wait, abandon the paste.
    const wait = (send: () => Promise<PasteResult | 'new'>, key?: number, repeat = false) => {
      const keys = this.#keys, until = Date.now() + 500;
      this.#after(key === undefined ? 'words' : repeat ? null : 'keys', async () => {
        if (repeat && key !== undefined && !this.#down.has(key)) return; // Ignore repeats after cancellation.
        let result: PasteResult | 'new' = false;
        if (!keys.skip) {
          const stop = Promise.withResolvers<boolean>();
          const giveUp = () => { keys.skip = true; stop.resolve(false); };
          let grace: ReturnType<typeof setTimeout> | undefined;
          keys.stop = () => {
            const left = until - Date.now();
            if (left <= 0 || keys !== this.#keys) giveUp();
            else grace ??= setTimeout(giveUp, left);
          };
          if (keys.clicks) keys.stop();
          const timer = setTimeout(() => stop.resolve(false), key === undefined ? 60_000 : 10_000);
          try { result = await Promise.race([stop.promise, send()]); } catch { /* Disconnected. */ }
          clearTimeout(timer); clearTimeout(grace); keys.stop = null;
          if (keys !== this.#keys) return;
        } else if (key === undefined) void send().catch(() => {});
        if (key === undefined) return;
        if (result === true || result === 'new') press(key);
        this.#onPaste?.(result === 'new' || result);
        // Release before waiting to avoid pasting twice.
        if (result === 'new') { release(key); await new Promise((ok) => setTimeout(ok, TAKEN)); }
      }, true);
    };
    ime.addEventListener('keydown', (e) => {
      if (id() === null || e.isComposing || e.keyCode === 229) return; // Windows uses 229 for keys handled by the IME.
      e.stopPropagation(); // Keep app shortcuts out of the guest input path.
      const k = KEYS[e.code];
      if (k === undefined) return;
      e.preventDefault();
      const from = e.repeat ? null : 'keys';
      if ((e.ctrlKey && e.code === 'KeyV') || (e.shiftKey && e.code === 'Insert')) {
        wait(() => paste(this.computer), k, e.repeat);
      } else {
        const copy = e.ctrlKey && (e.code === 'KeyC' || e.code === 'KeyX' || e.code === 'Insert');
        this.#after(from, () => { if (copy) copied(this.computer); press(k); });
      }
    });
    ime.addEventListener('keyup', (e) => {
      const k = KEYS[e.code];
      if (!this.#yours || k === undefined) return;
      e.stopPropagation();
      this.#after('keys', () => { release(k); });
    });
    const typed = (text: string) => { if (text && this.#yours) wait(() => type(this.computer, text)); };
    ime.addEventListener('compositionend', (e) => { typed(e.data); ime.value = ''; });
    ime.addEventListener('input', (e) => {
      const { isComposing, inputType, data } = e as InputEvent;
      if (isComposing) return;
      if (inputType === 'insertText' && data) typed(data); // Some input sources, such as the emoji picker, skip composition.
      ime.value = '';
    });
    ime.addEventListener('blur', () => { this.#release(); });
  }
}
