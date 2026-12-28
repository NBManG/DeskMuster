/** Move the preview directly so pointer movement skips React renders. */
import { useLayoutEffect, useRef, type PointerEvent as Down } from 'react';
import type { Task } from '../contract/index.ts';
import { call } from './model.ts';
import { acted, play } from './motion.ts';
import { Flag } from './parts.tsx';
import { store } from './store.ts';

const NEAR = 5;
export const dragging = store<{ task: string | null; title: string; over: string | null }>({ task: null, title: '', over: null });
const at = { x: 0, y: 0 };
let ghost: HTMLElement | null = null;
const place = () => { if (ghost) ghost.style.transform = `translate(${at.x + 9}px,${at.y + 11}px)`; };

export function startDrag(e: Down<HTMLElement>, task: Task): void {
  if (e.button !== 0 || (e.target as Element).closest('.b,.to,.pop')) return;
  const from = { x: e.clientX, y: e.clientY };
  const row = e.currentTarget;
  const { pointerId } = e;
  let going = false;

  const move = (m: PointerEvent) => {
    if (m.pointerId !== pointerId) return;
    at.x = m.clientX; at.y = m.clientY;
    if (!going) {
      if (Math.hypot(at.x - from.x, at.y - from.y) < NEAR) return;
      going = true;
      document.documentElement.classList.add('dragging');
      dragging.set({ task: task.id, title: task.title, over: null });
    }
    place();
    const over = document.elementFromPoint(at.x, at.y)?.closest<HTMLElement>('.scr[data-drop]')?.dataset.pc ?? null;
    dragging.set({ over });
  };
  const end = (drop: boolean) => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    removeEventListener('pointercancel', cancel);
    removeEventListener('blur', cancel);
    removeEventListener('keydown', key, true);
    if (!going) return;
    document.documentElement.classList.remove('dragging');
    // Suppress the click that follows a drop.
    const swallow = (c: Event) => { c.stopPropagation(); c.preventDefault(); };
    addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => removeEventListener('click', swallow, true), 0);
    const { over } = dragging.get();
    const clear = () => dragging.set({ task: null, over: null });
    if (drop && over) { acted(); clear(); void call('assign', { task: task.id, computer: over }); return; }
    const home = row.getBoundingClientRect();
    dragging.set({ over: null });
    const back = ghost && play(ghost, [{ transform: ghost.style.transform }, { transform: `translate(${home.x}px,${home.y}px)`, opacity: 0.4 }], 150);
    if (back) back.onfinish = clear; else clear();
  };
  const up = (u: PointerEvent) => { if (u.pointerId === pointerId) end(true); };
  const cancel = () => end(false);
  const key = (k: KeyboardEvent) => { if (k.key === 'Escape') { k.stopPropagation(); end(false); } };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', cancel);
  addEventListener('blur', cancel);
  addEventListener('keydown', key, true);
}

export function Ghost() {
  const on = dragging.use((d) => d.task !== null);
  const title = dragging.use((d) => d.title);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { ghost = box.current; place(); return () => { ghost = null; }; }, [on]);
  return on ? <div className="ghost" ref={box}><Flag of={null} />{title}</div> : null;
}
