/** React owns the screens and titles. Pan and zoom only move their containers. */
import { memo, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { Computer } from '../contract/index.ts';
import { Screen, stateText } from './computer.tsx';
import { DemoChip } from './demo.tsx';
import { dragging } from './drag.tsx';
import { findTask, useB, useText, view } from './model.ts';
import { Button, Clock, Flag, Icon } from './parts.tsx';
import { useOneToOne } from './screen.tsx';
import { aim, clamp, nearest, plan, pull, shift, zoom, type Point, type Stop } from './wall-layout.ts';

export function Wall({ camera }: { camera: RefObject<Stop | null> }) {
  const computers = useB(s => s.computers), n = computers.length;
  const t = useText().computers;
  const board = useRef<HTMLDivElement>(null), reset = useRef<HTMLButtonElement>(null);
  const most = useOneToOne(computers);
  const [shown, setShown] = useState(n);
  useLayoutEffect(() => mount(board.current!, reset.current!, camera, setShown, most), [camera, n, most]);
  return <>
    <div className="top">
      <b>{t.all}</b>
      <Button className="ic" aria-label={t.add} title={t.add} onClick={() => view.set({ create: 'debian' })}><Icon name="plus" /></Button>
      <span className="gap" />
      {shown < n && <span className="count" role="status">{t.visible(shown, n)}</span>}
      <Button ref={reset} className="b g s" hidden={shown >= n}><Icon name="layout-grid" size={14} />{t.showAll}</Button>
      <DemoChip />
    </div>
    <div className="wall" ref={board}>
      {computers.map(c => <Cell key={c.id} computer={c} />)}
    </div>
  </>;
}

const Cell = memo(function Cell({ computer: c }: { computer: Computer }) {
  const text = useText();
  const task = useB(s => findTask(s, c.task));
  return (
    <div className="pc">
      <Screen computer={c} task={task} />
      <div className="cap"><Flag of={c.flag} /><b title={c.name}>{c.name}</b><span className="activity"><span>{c.control === 'you' ? text.computers.heldIdle : task?.title ?? stateText(c, text)}</span></span>
        {task?.state === 'asking' ? <span className="need"><i className="dot" />{text.computers.asking}</span> : <Clock clock={c.clock} />}</div>
    </div>
  );
});

const still = matchMedia('(prefers-reduced-motion: reduce)');
const translate = ({ x, y }: Point) => `translate(${x}px,${y}px)`;

/** Accumulate small wheel and pinch deltas into discrete zoom steps. */
function wheelSteps() {
  let last = -Infinity, until = 0, sum = 0, same = false;
  return (e: WheelEvent) => {
    const px = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY, t = e.timeStamp, gap = t - last;
    if (!px) return 0;
    last = t;
    if (gap > 160 || sum * px < 0) { sum = 0; same = false; }
    if (e.ctrlKey || Math.abs(px) < 30 || gap < 25) {
      if (t < until) return 0;
      sum += e.ctrlKey ? px * 8 : px;
      if (Math.abs(sum) < (same ? 200 : 36)) return 0;
      until = t + 320;
    }
    same = true; sum = 0;
    return px < 0 ? 1 : -1;
  };
}

function mount(board: HTMLElement, reset: HTMLElement, camera: RefObject<Stop | null>, show: (n: number) => void, most: number) {
  const cells = [...board.querySelectorAll<HTMLElement>('.pc')];
  const foot = board.closest('.main')!.querySelector<HTMLElement>('.foot')!;
  const controller = new AbortController(), { signal } = controller;
  let steps: Stop[][], at: Stop, width = 0, height = 0;
  let aimed: (Point & { i: number }) | null = null;
  let down: { id: number; x: number; y: number; t: number; vx: number; vy: number; moved: boolean } | null = null;
  let delta = { x: 0, y: 0 };
  let moving: Animation[] = [];
  function stop() {
    for (const a of moving) a.cancel();
    moving = [];
    board.classList.remove('moving');
    cells.forEach((cell, i) => {
      cell.style.width = at.size + 'px';
      cell.style.transform = translate(at.spots[i]!);
    });
  }
  // Resume from the current transform. Defer resizing until the animation ends.
  function go(next: Stop, ms = 270) {
    const animate = ms > 0 && !still.matches;
    const from = animate ? cells.map(cell => getComputedStyle(cell).transform) : [];
    for (const a of moving) a.cancel();
    at = camera.current = next;
    show(next.visible.length);
    board.classList.toggle('zoomed', !!next.level);
    cells.forEach((cell, i) => { cell.inert = !next.spots[i]!.on; });
    if (!animate) { stop(); return; }
    board.classList.add('moving');
    moving = cells.map((cell, i) => cell.animate([
      { transform: from[i] },
      { transform: translate(next.spots[i]!) + ` scale(${next.size / parseFloat(cell.style.width)})` },
    ], { duration: ms, easing: 'cubic-bezier(.22,.68,.33,1)', fill: 'forwards' }));
    const first = moving[0]!;
    first.onfinish = () => { if (first === moving[0]) stop(); };
  }
  function all() { aimed = null; go(steps[0]![0]!); }
  const size = () => {
    const w = board.clientWidth, h = foot.offsetTop - board.offsetTop;
    if (!w || h <= 0 || (w === width && h === height) || (width && view.get().talk)) return;
    width = w; height = h;
    board.style.height = h + 'px';
    steps = plan(cells.length, w, h, most);
    const prev = camera.current, level = prev?.spots.length === cells.length ? Math.min(steps.length - 1, prev.level) : 0;
    const stops = steps[level]!;
    aimed = null;
    down = null;
    board.classList.remove('pan');
    go(!level || !prev ? stops[0]! : stops.find(s => s.col === prev.col && s.row === prev.row && s.cols === prev.cols && s.rows === prev.rows)
      ?? zoom(stops, prev.visible[0]!, { x: 0, y: 0 }), 0);
  };
  size();
  const observer = new ResizeObserver(size);
  observer.observe(foot);
  observer.observe(board.parentElement!);
  const blocked = () => view.get().talk || dragging.get().task || document.querySelector(':popover-open,dialog[open]');
  const wheel = wheelSteps();
  let bump: Animation | undefined;
  function limit(dir: number) {
    if (still.matches) return;
    bump?.cancel();
    bump = board.animate([{ transform: 'none' }, { transform: dir > 0 ? 'scale(1.012)' : 'scale(.988)' }, { transform: 'none' }],
      { duration: 190, easing: 'ease-out' });
  }
  board.addEventListener('wheel', e => {
    if (down || blocked()) return;
    e.preventDefault();
    const dir = wheel(e), stops = steps[at.level + dir];
    if (!dir) return;
    if (!stops) { limit(dir); return; }
    bump?.cancel();
    if (at.level + dir === 0) { all(); return; }
    const rect = board.getBoundingClientRect(), p = { x: e.clientX - rect.x, y: e.clientY - rect.y };
    if (!aimed || Math.hypot(p.x - aimed.x, p.y - aimed.y) >= 6) aimed = { ...p, i: aim(at, p) };
    go(zoom(stops, aimed.i, p));
  }, { passive: false, signal });

  reset.addEventListener('click', all, { signal });
  board.addEventListener('dblclick', e => { if (at.level && !(e.target as Element).closest('.scr')) all(); }, { signal });
  window.addEventListener('keydown', e => {
    if (!at.level || e.defaultPrevented || e.isComposing || blocked() || down) return;
    if (e.key === 'Escape') { e.preventDefault(); all(); return; }
    if (e.ctrlKey || e.altKey || e.metaKey || (e.target as Element).closest('textarea,input,select,[contenteditable]')) return;
    const dx = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft');
    const dy = Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp');
    if (!dx && !dy) return;
    e.preventDefault();
    const to = shift(steps[at.level]!, at, dx, dy);
    if (to) { aimed = null; go(to); } else limit(1);
  }, { signal });

  // Chromium can dispatch a click after a drag. Leave keyboard activation and the next press alone.
  let dragged = false;
  board.addEventListener('click', e => {
    if (dragged && e.detail) { dragged = false; e.preventDefault(); e.stopPropagation(); }
  }, { capture: true, signal });
  board.addEventListener('pointerdown', e => {
    dragged = false;
    if (!at.level || down || blocked() || e.button > 1 || (e.target as Element).closest('.pick')) return;
    if (e.button === 1) e.preventDefault();
    down = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, vx: 0, vy: 0, moved: false };
  }, { signal });
  window.addEventListener('pointermove', e => {
    if (!down || e.pointerId !== down.id) return;
    const dx = e.clientX - down.x, dy = e.clientY - down.y;
    if (!down.moved) {
      if (Math.hypot(dx, dy) < 5) return;
      down.moved = true; dragged = true; aimed = null;
      if (moving.length) stop();
      board.setPointerCapture(e.pointerId);
      board.classList.add('pan');
      delta = { x: 0, y: 0 };
    }
    const next = pull(steps[0]![0]!, at, dx, dy), dt = Math.max(1, e.timeStamp - down.t);
    down.vx = down.vx * .6 + (next.x - delta.x) / dt * .4;
    down.vy = down.vy * .6 + (next.y - delta.y) / dt * .4;
    down.t = e.timeStamp;
    delta = next;
    cells.forEach((cell, i) => { cell.style.transform = translate(at.spots[i]!) + translate(delta); });
  }, { signal });
  function end(e: PointerEvent) {
    if (!down || e.pointerId !== down.id) return;
    const d = down;
    down = null;
    if (!d.moved) return;
    board.classList.remove('pan');
    const flick = e.type === 'pointerup' && e.timeStamp - d.t < 70 ? 170 : 0;
    go(nearest(steps[at.level]!, at, {
      x: delta.x + clamp(d.vx, -2.4, 2.4) * flick, y: delta.y + clamp(d.vy, -2.4, 2.4) * flick,
    }), 240);
  }
  window.addEventListener('pointerup', end, { signal });
  window.addEventListener('pointercancel', end, { signal });
  return () => { controller.abort(); observer.disconnect(); bump?.cancel(); for (const a of moving) a.cancel(); };
}
