import { useEffect } from 'react';
import type { Scene } from '../contract/index.ts';
import { call, now, useB, useText, view } from './model.ts';
import { Button, Icon, usePop } from './parts.tsx';

const STARTS: Scene[] = ['first', 'idle', 'run', 'four', 'six', 'many', 'boot', 'done'];
const STATES: Scene[] = ['bad-key', 'offline', 'no-start', 'task-failed', 'no-memory', 'low-credit', 'downloading'];

export function DemoChip() { return useB((s) => s.demo !== null) ? <Chip /> : null; }

function Chip() {
  const t = useText().demo;
  const pop = usePop();
  const at = useB((s) => s.demo?.scene);
  useEffect(() => {
    // Explain that the tasks are simulated on first use.
    if (localStorage.getItem('told-demo')) return;
    localStorage.setItem('told-demo', '1');
    pop.show();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Only show this on mount.
  }, []);
  const pick = (scene: Scene) => {
    pop.close();
    view.set({ at: scene === 'done' ? { kind: 'results' } : { kind: 'all' }, to: undefined, talk: false, draft: '', files: [], create: null, fail: null, lit: null, heard: false, moreNext: false, moreDone: false });
    void call('demo', { scene });
  };
  const sample = () => {
    pop.close();
    const { demo } = now();
    if (demo) view.set({ at: { kind: 'all' }, draft: demo.sample.text, files: [demo.sample.file], to: null });
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.box textarea')?.focus());
  };
  const list = (scenes: Scene[]) => <div className="set-of">{scenes.map((s) => <Button key={s} className="tick" aria-checked={s === at} role="radio" onClick={() => pick(s)}>{t.scenes[s]}</Button>)}</div>;
  return (
    <>
      <Button className="demo-chip" {...pop.button}><span className="long">{t.chip}</span><span className="short">{t.chipShort}</span><Icon name="chevron-down" size={13} /></Button>
      <div {...pop.pop} className="pop demo-pop" role="dialog" aria-label={t.title}>
        <b>{t.title}</b><p>{t.body}</p>
        <Button className="b" onClick={sample}>{t.sample}</Button>
        <h4>{t.start}</h4>{list(STARTS)}<h4>{t.states}</h4>{list(STATES)}
      </div>
    </>
  );
}
