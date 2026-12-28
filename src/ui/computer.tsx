/** Screen and controls shared by the wall and the single computer view. */
import type { ReactNode } from 'react';
import type { Computer, Task } from '../contract/index.ts';
import { Act, useTurning } from './act.tsx';
import { dragging } from './drag.tsx';
import { call, go, useText } from './model.ts';
import { Button, Icon, Spin, Sure } from './parts.tsx';
import { Picture } from './screen.tsx';

export const stateText = (c: Computer, text: ReturnType<typeof useText>): string =>
  ({ on: text.computers.idle, off: text.computers.off, starting: text.computers.starting, downloading: text.computers.downloading, failed: text.computers.failed })[c.state];

export function Screen({ computer: c, task, solo = false }: { computer: Computer; task: Task | undefined; solo?: boolean }) {
  const text = useText();
  const over = dragging.use((d) => d.over === c.id);
  const turning = useTurning(c), held = turning ? turning.to === 'you' : c.control === 'you';
  const canDrop = c.state === 'on' || c.state === 'starting';
  return (
    <div className={`scr ${over ? 'over hold' : held ? 'hold' : task?.state === 'asking' ? 'ask' : ''}`} data-pc={c.id} data-drop={canDrop || undefined}>
      {c.screen ? <Picture screen={c.screen} computer={c.id} yours={solo && c.state === 'on' && c.control === 'you' && turning?.to !== 'ai'} /> : <NoScreen computer={c} solo={solo} task={task} />}
      {/* Cover the black boot screen until the desktop appears. */}
      {c.state === 'starting' && c.screen?.kind === 'live' && <NoScreen computer={c} solo={solo} task={task} />}
      {!solo && <Button className="see" aria-label={text.computers.screenOf(c.name)} onClick={() => go({ kind: 'computer', id: c.id })} />}
      {over && <span className="drop-here">{task && task.state !== 'done' ? text.computers.dropBusy(task.title) : text.computers.dropIdle}</span>}
    </div>
  );
}

function NoScreen({ computer: c, solo, task }: { computer: Computer; solo: boolean; task: Task | undefined }) {
  const text = useText();
  const t = text.computers;
  if (c.state === 'failed') {
    const [what, how] = c.why === 'image' && c.own ? t.ownImage : t.why[c.why ?? 'unknown'];
    return (
      <div className="msg" role="status"><b><Icon name="triangle-alert" /><span>{what}</span>{!solo && <span className="brief">{t.failed}</span>}</b><small>{how}</small>
        <div className="pick"><Start computer={c} className="b s">{t.again}</Start><Remove computer={c} className="b s" /></div></div>
    );
  }
  if (c.state === 'off') return <div className="msg"><b>{t.off}</b>{!solo && <div className="pick"><Start computer={c} className="b s" icon={<Icon name="power" size={14} />}>{t.start}</Start></div>}</div>;
  if (c.state === 'downloading' && c.download) {
    return (
      <div className="msg" role="status"><b>{t.downloading}</b>
        {c.download.total > 0 && <><div className="bar"><i style={{ transform: `scaleX(${c.download.done / c.download.total})` }} /></div>
          <small>{t.downloaded(c.download.done, c.download.total)}</small></>}
        {!c.own && <div className="pick"><Remove computer={c} className="b s" /></div>}</div>
    );
  }
  if (c.state === 'starting' && task?.kind === 'setup') {
    const line = task.line === text.setup.steps.copy ? text.setup.moving : task.line;
    return <div className="msg" role="status"><b>{!task.question && <Spin />}{line}</b>{task.question && <small>{task.question.text}</small>}</div>;
  }
  if (c.state === 'starting') return <div className="msg" role="status"><b><Spin />{t.starting}</b>{!c.own && <small>{t.startingHow}</small>}</div>;
  return <div className="msg"><small>{t.noPicture}</small></div>;
}

/** Keep the button disabled while the backend waits for memory. */
export function Start({ computer: c, className = 'b', icon, children }: { computer: Computer; className?: string; icon?: ReactNode; children: ReactNode }) {
  return <Act className={className} name="start" args={{ computer: c.id }} icon={icon} busy={c.turning?.to === 'on'} doing={useText().computers.turning.on}>{children}</Act>;
}

export function Remove({ computer: c, className = 'b' }: { computer: Computer; className?: string }) {
  const text = useText();
  return <Sure className={className} button={text.computers.remove} title={text.sure.remove(c.name)} note={text.sure.removeNote} yes={text.computers.remove} no={text.sure.keep}
    onYes={() => { void call('remove', { computer: c.id }); }} />;
}
