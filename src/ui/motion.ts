/** Only animate in response to user actions. */
const EASE = 'cubic-bezier(.2,.7,.2,1)';
const still = matchMedia('(prefers-reduced-motion: reduce)');
let last = 0;

export const acted = (): void => { last = performance.now(); };
const justActed = (): boolean => !still.matches && performance.now() - last < 700;

export function play(el: Element, frames: Keyframe[], duration: number): Animation | null {
  return still.matches ? null : el.animate(frames, { duration, easing: EASE });
}

// Zoom between the wall and a single computer
let screens = new Map<string, DOMRect>();
export function snap(): void {
  screens = new Map([...document.querySelectorAll<HTMLElement>('.right .scr[data-pc]:not([inert] *)')].map((el) => [el.dataset.pc as string, el.getBoundingClientRect()]));
}
/** Move a computer from its previous position if it appears in both views. */
export function settle(): void {
  if (!justActed()) { screens.clear(); return; }
  const here = [...document.querySelectorAll<HTMLElement>('.right .scr[data-pc]:not([inert] *)')];
  // Only animate the computer we just left.
  for (const el of here) {
    const from = screens.get(el.dataset.pc as string);
    const to = el.getBoundingClientRect();
    if (!from || Math.abs(from.width - to.width) < 2) continue;
    const cell = el.closest<HTMLElement>('.pc');
    if (cell) cell.style.zIndex = '1';
    const moving = play(el, [
      { transformOrigin: '0 0', transform: `translate(${from.x - to.x}px,${from.y - to.y}px) scale(${from.width / to.width})` },
      { transformOrigin: '0 0', transform: 'none' },
    ], 190);
    if (moving && cell) moving.onfinish = () => { cell.style.zIndex = ''; };
  }
  screens.clear();
}

// Task order in the sidebar
let rows = new Map<string, number>();
let order = '';
export function slide(list: HTMLElement): void {
  const els = [...list.querySelectorAll<HTMLElement>('.task[data-task]')];
  const nowOrder = els.map((el) => `${el.dataset.group}${el.dataset.task}`).join();
  const moved = nowOrder !== order && justActed();
  order = nowOrder;
  const at = new Map(els.map((el) => [el.dataset.task as string, el.offsetTop]));
  if (moved) {
    for (const el of els) {
      const from = rows.get(el.dataset.task as string);
      const by = from === undefined ? 0 : from - (at.get(el.dataset.task as string) as number);
      if (by) play(el, [{ transform: `translateY(${by}px)` }, { transform: 'none' }], 200);
    }
  }
  rows = at;
}
