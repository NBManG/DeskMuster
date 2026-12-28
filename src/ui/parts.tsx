import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { useText } from './model.ts';
import type { Computer, FileKind, Flag as FlagName } from '../contract/index.ts';

export function useTabFocus(active = true) {
  const [tabbed, setTabbed] = useState(false);
  // Text inputs can match :focus-visible after a mouse click. Track Tab separately.
  const byTab = useRef(false);
  useEffect(() => {
    if (!active) return;
    byTab.current = false;
    const got = (e: KeyboardEvent | PointerEvent) => { byTab.current = 'key' in e && e.key === 'Tab'; };
    window.addEventListener('keydown', got, true);
    window.addEventListener('pointerdown', got, true);
    return () => { window.removeEventListener('keydown', got, true); window.removeEventListener('pointerdown', got, true); };
  }, [active]);
  return { 'data-keys': tabbed || undefined, onFocus: () => setTabbed(byTab.current), onBlur: () => setTabbed(false), onPointerDown: () => setTabbed(false) };
}

export type IconName =
  | 'arrow-left' | 'arrow-up' | 'check' | 'chevron-down' | 'chevron-up' | 'download' | 'file-text' | 'gauge' | 'hard-drive' | 'image' | 'layout-grid' | 'mouse-pointer-2'
  | 'copy' | 'keyboard' | 'circle-help' | 'circle-check' | 'circle-x' | 'square' | 'arrow-down' | 'loader-circle' | 'clock-3' | 'expand' | 'circle-minus' | 'circle' | 'circle-stop' | 'search' | 'chevron-right'
  | 'panel-left' | 'pause' | 'play' | 'plus' | 'power' | 'rotate-cw' | 'settings' | 'table-2' | 'trash-2' | 'triangle-alert' | 'undo-2' | 'x';

export function Icon({ name, size }: { name: IconName; size?: number }) {
  return <svg className="i" aria-hidden="true" style={size ? { width: size, height: size } : undefined}><use href={`#i-${name}`} /></svg>;
}
export const fileIcon: Record<FileKind, IconName> = { doc: 'file-text', sheet: 'table-2', image: 'image' };

const FLAGS: Record<FlagName, [string, string, string]> = {
  teal: ['#15464C', '#2C7C7E', 'M0 0L22 14H0z'],
  ochre: ['#7A4A17', '#B9782E', 'M0 7h22v7H0z'],
  indigo: ['#27315F', '#4C5C9E', 'M0 0l11.4 7L0 14z'],
  moss: ['#37482A', '#64803F', 'M0 0h8v14H0z'],
  plum: ['#5A2440', '#8F4467', 'M11 0h11v7H11zM0 7h11v7H0z'],
  slate: ['#3A444D', '#64727E', 'M0 5h22v4H0z'],
};
export const flagNames = Object.keys(FLAGS) as FlagName[];
export const flagColor = (f: FlagName): string => FLAGS[f][1];
export function Flag({ of }: { of: FlagName | null }) {
  if (!of) return <svg className="flag none" viewBox="0 0 22 14" aria-hidden="true"><rect x=".5" y=".5" width="21" height="13" rx="2" fill="none" stroke="currentColor" /></svg>;
  const [ground, mark, shape] = FLAGS[of];
  return <svg className="flag" viewBox="0 0 22 14" aria-hidden="true"><path d="M0 0h22v14H0z" fill={ground} /><path d={shape} fill={mark} /></svg>;
}
export function Logo() {
  return <svg viewBox="0 0 19 15" aria-hidden="true"><rect x=".8" y=".8" width="17.4" height="13.4" rx="2.6" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M1.6 2.6V12a1.4 1.4 0 0 0 1.4 1.4h13z" fill="currentColor" /></svg>;
}
export const Spin = () => <b className="spin" />;

export function Button({ className = 'b', ...rest }: ComponentProps<'button'>) { return <button type="button" className={className} {...rest} />; }

export function Clock({ clock, before = 0 }: { clock: Computer['clock']; /** Milliseconds accumulated on earlier runs. */ before?: number }) {
  const [, beat] = useState(0);
  const going = clock?.since != null;
  useEffect(() => {
    if (!going) return;
    const timer = setInterval(() => beat((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [going]);
  if (!clock && !before) return <time />;
  // eslint-disable-next-line react-hooks/purity -- Read the current time on each tick.
  const secs = Math.floor((before + (clock?.spent ?? 0) + (clock?.since == null ? 0 : Math.max(0, Date.now() - clock.since))) / 1000);
  const m = Math.floor(secs / 60), s = String(secs % 60).padStart(2, '0');
  return <time>{m < 60 ? `${m}:${s}` : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${s}`}</time>;
}

/** Keep the content mounted until the closing animation ends. */
export function Fold({ open, grow = true, children }: { open: boolean; grow?: boolean; children: ReactNode }) {
  const [there, setThere] = useState(open);
  if (open && !there) setThere(true);
  if (!open && !there) return null;
  return (
    <div className={`fold ${grow ? 'grow' : ''} ${open ? '' : 'shut'}`} inert={!open}
      onTransitionEnd={(e) => { if (!open && e.target === e.currentTarget && e.propertyName === 'height') setThere(false); }}>
      {children}
    </div>
  );
}


/** Native popovers handle outside clicks, Escape and focus restoration. */
export function usePop() {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  // Set the anchor explicitly for programmatic opens and the closing frame.
  const anchor = `--${id.replace(/[^a-zA-Z0-9]/g, '')}`;
  return {
    open,
    close: () => ref.current?.hidePopover(),
    show: () => ref.current?.showPopover(),
    button: { style: { anchorName: anchor }, popoverTarget: id, 'aria-expanded': open, 'aria-haspopup': true as const },
    pop: { id, ref, popover: 'auto' as const, style: { positionAnchor: anchor }, onToggle: (e: { newState: string }) => setOpen(e.newState === 'open') },
  };
}
export type Pop = ReturnType<typeof usePop>;

export function Menu({ pop, className = 'menu', label, children }: { pop: Pop; className?: string; label: string; children: ReactNode }) {
  const items = () => [...(pop.pop.ref.current?.querySelectorAll<HTMLElement>('.mi') ?? [])];
  return (
    <div {...pop.pop} role="menu" aria-label={label} className={`pop ${className}`}
      onToggle={(e) => { pop.pop.onToggle(e); if (e.newState === 'open') (items().find((x) => x.getAttribute('aria-checked') === 'true') ?? items()[0])?.focus({ focusVisible: false } as FocusOptions); }}
      onKeyDown={(e) => {
        const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
        const all = items();
        if (!step && e.key !== 'Home' && e.key !== 'End') return;
        e.preventDefault();
        const at = all.indexOf(document.activeElement as HTMLElement);
        const to = step ? (at + step + all.length) % all.length : e.key === 'Home' ? 0 : all.length - 1;
        all[to]?.focus({ focusVisible: true } as FocusOptions);
      }}>
      {children}
    </div>
  );
}
export function Item({ on, pop, onPick, children }: { on?: boolean; pop: Pop; onPick: () => void; children: ReactNode }) {
  return (
    <button type="button" role={on === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={on} tabIndex={-1} className={`mi ${on ? 'on' : ''}`}
      onClick={() => { pop.close(); onPick(); }}>{children}</button>
  );
}
export function Select<T extends string>({ value, options, onPick, label, className = 'to on', wide = false, placeholder = '' }: {
  value: T; options: { id: T; name: string }[]; onPick: (id: T) => void; label: string; className?: string; wide?: boolean; placeholder?: string;
}) {
  const pop = usePop();
  const text = useText();
  const name = options.find((o) => o.id === value)?.name ?? placeholder;
  return (
    <>
      <Button className={className} aria-label={`${label}${text.label}${name}`} {...pop.button}>{name}<Icon name="chevron-down" size={className === 'field' ? 16 : 14} /></Button>
      <Menu pop={pop} label={label} className={`menu ${wide ? 'wide' : ''}`}>
        {options.map((o) => <Item key={o.id} pop={pop} on={o.id === value} onPick={() => onPick(o.id)}>{o.name}{o.id === value && <Icon name="check" />}</Item>)}
      </Menu>
    </>
  );
}
export function Sure({ className = 'b', button, title, note, yes, no, onYes }: { className?: string; button: ReactNode; title: string; note: string; yes: string; no: string; onYes: () => void }) {
  const pop = usePop();
  return (
    <>
      <Button className={className} {...pop.button}>{button}</Button>
      <div {...pop.pop} role="dialog" aria-label={title} className="pop ask-pop">
        <b>{title}</b><p>{note}</p>
        <div className="acts"><Button className="b g" onClick={pop.close}>{no}</Button><Button className="b k" onClick={() => { pop.close(); onYes(); }}>{yes}</Button></div>
      </div>
    </>
  );
}
