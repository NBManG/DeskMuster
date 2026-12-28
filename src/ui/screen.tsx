/**
 * Screen sources paint directly into the container.
 *
 * Frequent frame updates bypass React.
 * Register each source by Screen.kind in SOURCES.
 */
import { memo, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import type { Computer, Screen as Shown } from '../contract/index.ts';
import { bridge, view as appView } from './model.ts';
import { store } from './store.ts';

export interface ScreenSource<S extends Shown = Shown> {
  attach(box: HTMLElement, screen: S, computer: string): {
    change(screen: S): void;
    /** Route input here when the user takes over. */
    control?(yes: boolean): void;
    detach(): void;
  };
}

/** Actual width in device pixels. The guest can change its resolution after boot. */
const seen = store<Record<string, number>>({});
/** Moving between monitors can change the scale without resizing the window. */
const scale = () => window.devicePixelRatio;
function follow(got: () => void): () => void {
  const stop = new AbortController();
  const next = () => { matchMedia(`(resolution: ${scale()}dppx)`).addEventListener('change', () => { next(); got(); }, { once: true, signal: stop.signal }); };
  next();
  return () => { stop.abort(); };
}
/** Cap the frame at the narrowest known screen width in CSS pixels to avoid upscaling. */
export function useOneToOne(computers: Computer[]): number {
  const known = seen.use((s) => Math.min(...computers.map((c) => (c.state === 'on' ? s[c.id] : undefined) ?? c.pixels?.width ?? s[c.id] ?? Infinity)));
  return known / useSyncExternalStore(follow, scale);
}

const url = (picture: string) => `app://media/${encodeURI(picture)}`;

/** Decode the next image before replacing the current one. */
const still: ScreenSource<Extract<Shown, { kind: 'still' }>> = {
  attach(box, first) {
    let at = '';
    let gone = false;
    const change = ({ picture }: { picture: string }) => {
      if (picture === at) return;
      at = picture;
      const img = new Image();
      img.className = 'pix';
      img.alt = '';
      img.draggable = false;
      img.src = url(picture);
      const swap = () => { if (!gone && at === picture) box.replaceChildren(img); };
      img.decode().then(swap, () => {});
    };
    change(first);
    return { change, detach() { gone = true; box.replaceChildren(); } };
  },
};

/** Redraw the full test frame to approximate the cost of a live screen. */
const moving: ScreenSource<Extract<Shown, { kind: 'moving' }>> = {
  attach(box, first) {
    const canvas = document.createElement('canvas');
    canvas.className = 'pix';
    canvas.width = 1600; canvas.height = 900;
    const pen = canvas.getContext('2d', { alpha: false }) as CanvasRenderingContext2D;
    const img = new Image();
    const tile = box.closest<HTMLElement>('.pc');
    let frame = 0, count = 0, last = -Infinity;
    const draw = (t: number) => {
      frame = requestAnimationFrame(draw);
      if (!img.complete || !img.naturalWidth || (tile?.inert && t - last < 1000)) return;
      last = t;
      const y = 90 + Math.round((Math.sin(t / 900) + 1) * 150);
      pen.drawImage(img, 0, 0);
      pen.drawImage(img, 150, 200, 1280, 560, 150, 200 - (y - 240) / 3, 1280, 560);
      pen.fillStyle = '#111';
      pen.beginPath();
      const cx = 800 + Math.sin(t / 700) * 420, cy = 430 + Math.cos(t / 500) * 190;
      pen.moveTo(cx, cy); pen.lineTo(cx, cy + 22); pen.lineTo(cx + 15, cy + 15); pen.fill();
      canvas.dataset.frames = String(++count);
    };
    const change = ({ picture }: { picture: string }) => { if (img.src !== url(picture)) img.src = url(picture); };
    change(first);
    box.replaceChildren(canvas);
    frame = requestAnimationFrame(draw);
    return { change, detach() { cancelAnimationFrame(frame); box.replaceChildren(); } };
  },
};

/** The preload script owns the live canvas. See src/shell/live.ts. */
const live: ScreenSource<Extract<Shown, { kind: 'live' }>> = {
  attach(box, first, computer) {
    const view = bridge.showScreen(box, computer, first.pid, (width) => { seen.set({ [computer]: width }); }, result => {
      if (result !== true) appView.set({ fail: result || 'paste', talk: false });
      else if (appView.get().fail === 'paste' || appView.get().fail === 'paste-too-long') appView.set({ fail: null });
    });
    return { change: ({ pid }) => { view.change(pid); }, control: (yes) => { view.control(yes); }, detach: () => { view.detach(); } };
  },
};

const SOURCES: { [K in Shown['kind']]: ScreenSource<Extract<Shown, { kind: K }>> } = { still, moving, live };

export const Picture = memo(function Picture({ screen, computer, yours }: { screen: Shown; computer: string; yours: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const live = useRef<ReturnType<ScreenSource['attach']> | null>(null);
  const latest = useRef(screen);
  const { kind } = screen;
  // Attach before paint to avoid a black frame when zooming in.
  useLayoutEffect(() => {
    const source = SOURCES[kind] as ScreenSource;
    const attached = source.attach(box.current as HTMLElement, latest.current, computer);
    live.current = attached;
    return () => { attached.detach(); live.current = null; };
  }, [kind, computer]);
  useLayoutEffect(() => { latest.current = screen; live.current?.change(screen); }, [screen]);
  useLayoutEffect(() => { live.current?.control?.(yours); }, [yours, kind, computer]);
  return <div className="pix" ref={box} />;
});
