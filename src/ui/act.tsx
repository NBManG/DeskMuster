import type { ReactNode } from 'react';
import type { CallName, Calls, Computer, Turning } from '../contract/index.ts';
import { call, keyOf, view } from './model.ts';
import { Button, Spin } from './parts.tsx';

export function useActing<K extends CallName>(name: K, args: Calls[K]): boolean {
  const key = keyOf(name, args);
  return view.use((v) => v.acting[key] !== undefined);
}
/** Keep showing progress across navigation while the backend is busy. */
export function Act<K extends CallName>({ name, args, icon, doing, busy = false, className = 'b', after, onClick, children }: {
  name: K; args: Calls[K]; icon?: ReactNode; doing: string; busy?: boolean; className?: string; /** Runs after the local click handler accepts the action. */ after?: () => void; /** Return false to cancel. */ onClick?: () => boolean; children: ReactNode;
}) {
  const acting = useActing(name, args) || busy;
  // Catch the second click before it passes through the disabled button.
  return <Button className={className} disabled={acting} aria-busy={acting} style={acting ? { pointerEvents: 'auto' } : undefined}
    onClick={() => { if (onClick?.() !== false) { void call(name, args); after?.(); } }}>{acting ? <Spin /> : icon}{acting ? doing : children}</Button>;
}

const TURNS: [CallName, Turning['to']][] = [['takeOver', 'you'], ['pause', 'paused'], ['handBack', 'ai'], ['resume', 'go'], ['start', 'on']];
/** Show local feedback until the backend reports a transition. */
export function useTurning(c: Computer | undefined): Turning | null {
  const id = c?.id ?? '';
  const mine = view.use((v) => TURNS.find(([name]) => v.acting[`${name}:${id}`] !== undefined)?.[1] ?? null);
  return c?.turning ?? (mine && { to: mine, waits: null });
}
