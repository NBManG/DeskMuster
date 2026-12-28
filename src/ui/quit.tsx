import { useEffect, useRef } from 'react';
import { bridge, useB, useText, view } from './model.ts';
import { Button, Flag } from './parts.tsx';

export function Quit() { return view.use((v) => v.quitting) ? <Dialog /> : null; }

function Dialog() {
  const text = useText(), t = text.quit;
  const tasks = useB((s) => s.tasks), computers = useB((s) => s.computers);
  const busy = tasks.filter((x) => x.redoes), paid = tasks.some((x) => x.state === 'working' && !x.redoes);
  const held = text.list(computers.filter((c) => c.control === 'you').map((c) => c.name));
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => { box.current?.showModal(); bridge.setTone({ dimmed: true }); return () => bridge.setTone({ dimmed: false }); }, []);
  const stay = () => view.set({ quitting: false });
  return (
    <dialog ref={box} className="dlg small" aria-label={t.title} onClose={stay}>
      <h3>{t.title}</h3>
      {held && <p>{t.held(held)}</p>}
      {busy.length > 0 && <><p>{t.redo(busy.length, busy.every((x) => x.steady) ? 'on' : busy.some((x) => x.steady || x.leaves?.includes('deed')) ? 'both' : 'over')}</p><ul>{busy.map((x) => <li key={x.id}><Flag of={computers.find((c) => c.id === x.computer)?.flag ?? null} />{x.title}</li>)}</ul></>}
      <p>{t.keep(busy.length > 0, paid)}</p><p>{t.hide}</p>
      <div className="acts"><Button className="b g" autoFocus onClick={stay}>{t.stay}</Button><Button className="b k" onClick={bridge.quit}>{t.leave}</Button></div>
    </dialog>
  );
}
