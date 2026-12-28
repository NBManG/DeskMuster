import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { Task } from '../contract/index.ts';
import { Remove, Screen, Start, stateText } from './computer.tsx';
import { Answer } from './answer.tsx';
import { DemoChip } from './demo.tsx';
import { First } from './first.tsx';
import { Act, useTurning } from './act.tsx';
import { statusOf } from './history.ts';
import { bridge, call, canCancelInAnswer, findComputer, findTask, go, report, stepNo, useB, useStage, taskText, useText, view, type Stage as Which } from './model.ts';
import { useOneToOne } from './screen.tsx';
import { settle } from './motion.ts';
import { Button, Clock, Flag, Icon, Spin, Sure, fileIcon } from './parts.tsx';
import { Wall } from './wall.tsx';
import type { Stop } from './wall-layout.ts';
import { Settings } from './settings.tsx';
import { Busy, Usage } from './usage.tsx';

export function Stage() {
  const stage = useStage();
  useLayoutEffect(settle, [stage]);
  const [kind, id = ''] = stage.split(':') as [string, string?];
  const one = useB((s) => kind === 'solo' ? findComputer(s, id) : undefined), most = useOneToOne(one ? [one] : []);
  const camera = useRef<Stop | null>(null);
  const count = useB(s => s.computers.length);
  useLayoutEffect(() => {
    if (camera.current?.spots.length !== count) camera.current = null;
  }, [count]);
  return (
    <div className={`right on-${kind}`} style={most < Infinity ? { '--guest': `${most}px` } as CSSProperties : undefined}>
      {stage !== 'all' && <Top stage={stage} id={id} />}
      {kind === 'first' ? <First /> : kind === 'settings' ? <Settings /> : kind === 'usage' ? <Usage /> : kind === 'results' ? <Results />
        : kind === 'solo' ? <Solo key={id} id={id} /> : kind === 'result' ? <Result id={id} /> : <Wall camera={camera} />}
    </div>
  );
}

/** Report trouble on other computers outside the wall view. The current computer shows its own errors. */
function Down({ except }: { except: string }) {
  const text = useText();
  const names = useB((s) => text.list(s.computers.filter((c) => c.state === 'failed' && c.id !== except).map((c) => c.name)));
  return names && <Button className="back down" onClick={() => go({ kind: 'all' })}><Icon name="triangle-alert" />{text.computers.down(names)}</Button>;
}

function Top({ stage, id }: { stage: Which; id: string }) {
  const text = useText();
  return (
    <div className="top">
      {stage !== 'first' && <>
        <Button className="back" onClick={() => go({ kind: 'all' })}><Icon name="arrow-left" />{text.computers.all}</Button>
        <Down except={id} />
      </>}
      <span className="gap" />
      <DemoChip />
    </div>
  );
}

// Single computer

function Solo({ id }: { id: string }) {
  const text = useText();
  const c = useB((s) => findComputer(s, id));
  const task = useB((s) => findTask(s, c?.task ?? null));
  const turning = useTurning(c);
  if (!c) return null;
  const t = text.computers;
  const yours = c.control === 'you';
  const line = turning ? [t.turning[turning.to], turning.waits && t.waits[turning.waits]].filter(Boolean).join(text.comma) : yours ? (task?.steady ? t.heldSteady : task ? t.held(stepNo(task)) : t.heldIdle) : c.control === 'paused' && task ? task.steady ? text.side.still : t.paused(stepNo(task))
    : task?.kind === 'setup' ? t.preparing : task?.title ?? stateText(c, text);
  const cancel = task && (task.steady || !canCancelInAnswer(task)) && (task.steady ? <Act name="cancel" args={{ task: task.id }} doing={text.task.stopping} after={() => go({ kind: 'task', id: task.id })}>{text.task.stop}</Act> :
    <Sure button={text.task.cancel} title={text.sure.cancel(task.title)} note={text.sure.cancelNote(c.name, task.leaves?.includes('deed') ?? false)} yes={text.task.cancel} no={text.sure.keep}
      onYes={() => { void call('cancel', { task: task.id }); go({ kind: 'all' }); }} />
  );
  const takeOver = <Act name="takeOver" args={{ computer: id }} busy={turning?.to === 'you'} doing={t.turning.you} icon={<Icon name="mouse-pointer-2" />}>{t.takeOver}</Act>;
  const shutDown = <Act name="shutDown" args={{ computer: id }} doing={t.turningOff}>{t.shutDown}</Act>;
  let acts: ReactNode;
  if (yours) acts = cancel ?? null;
  else if (c.state === 'off') acts = <><Start computer={c} icon={<Icon name="power" />}>{t.start}</Start><Remove computer={c} /></>;
  else if (task?.kind === 'setup' || c.state !== 'on') acts = null;
  else if (!task) acts = <>{takeOver}{shutDown}</>;
  else if (task.state === 'asking') acts = <>{takeOver}{cancel}</>;
  else {
    acts = <>{takeOver}{c.control === 'paused'
      ? <Act name="resume" args={{ computer: id }} busy={turning?.to === 'go'} doing={t.turning.go} icon={<Icon name="play" />}>{t.resume}</Act>
      : <Act name="pause" args={{ computer: id }} busy={turning?.to === 'paused'} doing={t.turning.paused} icon={<Icon name="pause" />}>{t.pause}</Act>}{cancel}</>;
  }
  return (
    <div className="solo">
      {yours && turning?.to !== 'ai' ? <div className="yours" role="status">{t.yours}<Act name="handBack" args={{ computer: id }} doing={t.turning.ai}>{t.handBack}</Act></div>
        : (turning?.to === 'you' || turning?.to === 'ai') && <div className="yours turns" role="status"><Spin />{line}</div>}
      <Screen computer={c} task={task} solo />
      <div className="cap"><Flag of={c.flag} /><b>{c.name}</b>
        <div className="now"><span title={line}>{line}</span>{c.state === 'on' && <Busy computer={c} />}</div>
        {yours ? <time /> : <Clock clock={c.clock} />}{acts}</div>
    </div>
  );
}

// Results

const walls = import.meta.glob<string>('./art/wall-*.webp', { eager: true, import: 'default', query: '?url' });

const wall = (flag: string) => ({ backgroundImage: `url(${walls[`./art/wall-${flag}.webp`]})` });

/** The screenshot can replace the default answer or file preview. */
function Paper({ task, shot = false }: { task: Task; shot?: boolean }) {
  const text = useText();
  if (!task.result) return null;
  const { look, preview, flag, screen, answer } = task.result, bare = !task.files.length;
  if (answer && !(shot && screen) && bare) return <div className="scr paper note" style={wall(flag)}><div className="sheet-of" tabIndex={0}><Answer text={answer} /></div></div>;
  const picture = shot || bare ? screen : preview;
  if ((shot || bare) && picture) return <div className="scr"><img className="pix" src={`app://media/${picture}`} alt="" draggable={false} decoding="async" /></div>;
  return (
    <div className={`scr paper ${look === 'flat' ? 'flat' : ''}`} style={wall(flag)}>
      {look === 'stack' && <><u /><u /></>}{picture ? <img src={`app://media/${picture}`} alt="" draggable={false} decoding="async" /> : <div className="msg"><b>{bare ? text.results.noScreen : text.results.noPreview}</b><small>{bare ? text.results.noScreenHow : text.results.noPreviewHow}</small></div>}
    </div>
  );
}

function Copy({ words }: { words: string }) {
  const { copy, copied } = useText().results;
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(false), 1500); return () => clearTimeout(t); }, [done]);
  return <Button className="b k" onClick={() => { bridge.copyText(words); setDone(true); }}>{done ? copied : copy}</Button>;
}

function Result({ id }: { id: string }) {
  const text = useText();
  const task = useB((s) => findTask(s, id));
  const shot = view.use((v) => v.shot);
  const where = useB((s) => findComputer(s, task?.computer ?? null));
  if (task?.state === 'cancelled') return <Cancelled task={task} />;
  if (!task?.result) return null;
  const t = text.results, file = task.files[0], { result, steady } = task;
  const { summary, unsure, accepted, screen, answer } = result;
  const voice = taskText(task, text);
  const said = `${accepted || steady || result.plain ? summary : voice.results.checked(summary)}${unsure && !accepted ? `${voice.next}${voice.results.unsure(unsure.what)}` : ''}`;
  const turn = (other: string) => screen && <Button onClick={() => view.set({ shot: !shot })}>{shot ? other : t.seeScreen}</Button>;
  return (
    <div className="solo"><Paper task={task} shot={shot} />
      <div className="cap two"><Icon name={file ? fileIcon[file.kind] : statusOf(task) === 'ended' ? 'circle-minus' : 'check'} /><b>{file?.name ?? task.title}</b><span>{said}</span><time>{(!file && !answer || shot) && screen ? (steady ? t.whenStopped : t.whenDone) : ''}</time>
        {file ? <>{shot && turn(t.seeFile)}<Button onClick={() => void report(bridge.openFile(file.id))}>{t.open}</Button>
          <Button className="b k" onClick={() => void report(bridge.saveFiles([file.id]))}>{t.save}</Button></>
          : answer ? <>{turn(t.seeAnswer)}<Copy words={answer} /></>
            : where && <Button onClick={() => go({ kind: 'computer', id: where.id })}>{t.goTo(where.name)}</Button>}</div>
    </div>
  );
}

function Cancelled({ task }: { task: Task }) {
  const text = useText(), t = text.results;
  const { files, steps, result } = task, [file] = files, screen = result?.screen;
  return (
    <div className="solo">
      {screen ? <div className="scr"><img className="pix" src={`app://media/${screen}`} alt="" draggable={false} decoding="async" /></div>
        : <div className="scr"><div className="msg"><b>{steps.length ? t.noScreen : t.notBegun}</b><small>{t.notBegunHow}</small></div></div>}
      <div className="cap two"><Icon name="x" /><b>{task.title}</b><span>{steps.length ? t.cancelledAt(stepNo(task), steps.length) : t.notBegun}</span><time>{screen ? t.whenCancelled : ''}</time>
        {file && <>{files.length === 1 && <Button onClick={() => void report(bridge.openFile(file.id))}>{t.open}</Button>}<Button onClick={() => void report(bridge.saveFiles(files.map((f) => f.id)))}>{t.save}</Button></>}
        <Act className="b k" name="retry" args={{ task: task.id }} doing={text.task.again}>{text.task.retry}</Act></div>
    </div>
  );
}

function Results() {
  const text = useText();
  const tasks = useB((s) => s.tasks);
  const done = tasks.filter((t) => t.state === 'done' && t.result).sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0));
  const files = done.flatMap((t) => t.files.map((f) => f.id));
  return (
    <div className="scroll"><div className="results">
      <div className="ttl"><h2>{done.length ? text.results.title(done.length) : text.results.none}</h2><span className="gap" />
        {files.length > 0 && <Button className="b k" onClick={() => void report(bridge.saveFiles(files))}>{text.results.saveAll}</Button>}</div>
      <div className="grid">{done.map((t) => (
        <Button key={t.id} className="card" onClick={() => go({ kind: 'task', id: t.id })}>
          <Paper task={t} /><div className="cap"><b>{t.files[0]?.name ?? t.title}</b></div><p>{t.result?.summary}{t.result?.unsure && !t.result.accepted && `${taskText(t, text).next}${taskText(t, text).results.unsure(t.result.unsure.what)}`}</p>
        </Button>
      ))}</div>
    </div></div>
  );
}
