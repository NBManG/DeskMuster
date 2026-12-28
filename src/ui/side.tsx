import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Computer, Steady, Step, Task, Trouble } from '../contract/index.ts';
import { startDrag, dragging } from './drag.tsx';
import { Act, useTurning } from './act.tsx';
import { statusOf } from './history.ts';
import { bridge, call, canCancelInAnswer, go, openTask, report, stepNo, useB, taskText, useText, view } from './model.ts';
import { slide } from './motion.ts';
import { Button, Clock, Flag, Fold, Icon, Logo, Select, Spin, fileIcon } from './parts.tsx';
import { TaskUsed, useHint } from './usage.tsx';

const FEW_NEXT = 4, FEW_DONE = 1, FEW_OFF = 3, MANY = 12;

export function Side() {
  const text = useText();
  const update = useB(s => s.updateStatus === 'available');
  const settings = update ? text.side.settings + text.comma + text.settings.newVersion : text.side.settings;
  const narrow = view.use((v) => v.narrow);
  const at = view.use((v) => v.at.kind), hint = useHint();
  const page = (kind: 'usage' | 'settings') => () => go(at === kind ? { kind: 'all' } : { kind });
  const fresh = () => { go({ kind: 'all' }); requestAnimationFrame(() => document.querySelector<HTMLElement>('.box textarea')?.focus()); };
  const fold = (to: boolean) => { localStorage.setItem('narrow', to ? '1' : '0'); view.set({ narrow: to }); };
  if (narrow) {
    return (
      <aside className="side rail">
        <div className="top"><Logo /></div>
        <Button className="ic" aria-label={text.side.expand} title={text.side.expand} onClick={() => fold(false)}><Icon name="panel-left" /></Button>
        <Button className="ic" aria-label={text.side.newTask} title={text.side.newTask} onClick={fresh}><Icon name="plus" /></Button>
        <Rail onMore={() => fold(false)} />
        <Button className={`ic ${hint.warn ? 'badge' : ''}`} aria-label={hint.warn ? `${text.usage.title}${text.comma}${hint.say}` : text.usage.title} title={hint.warn ? hint.say : text.usage.title} onClick={() => go({ kind: 'usage' })}><Icon name="gauge" />{hint.warn && <i className="dot" />}</Button>
        <Button className={update ? "ic badge" : "ic"} aria-label={settings} title={settings} onClick={() => go({ kind: 'settings' })}><Icon name="settings" />{update && <i className="dot" />}</Button>
      </aside>
    );
  }
  return (
    <aside className="side">
      <div className="top"><span className="mark"><Logo />{text.app}</span><span className="gap" />
        <Button className="ic" aria-label={text.side.collapse} title={text.side.collapse} onClick={() => fold(true)}><Icon name="panel-left" /></Button></div>
      <Button className="fresh" onClick={fresh}><Icon name="plus" />{text.side.newTask}</Button>
      <List />
      <div className="low">
        <Button className={`set ${at === 'usage' ? 'on' : ''}`} aria-pressed={at === 'usage'} onClick={page('usage')}><Icon name="gauge" /><span>{text.usage.title}</span>{hint.say && <small className={hint.warn ? 'w' : ''}>{hint.warn && <i className="dot" />}{hint.say}</small>}</Button>
        <Button className={`set ${at === 'settings' ? 'on' : ''}`} aria-pressed={at === 'settings'} onClick={page('settings')}><Icon name="settings" /><span>{text.side.settings}</span>{update && <small>{text.settings.newVersion}</small>}</Button>
      </div>
    </aside>
  );
}

const NONE: Task[] = [];
function useGroups() {
  const tasks = useB((s) => s.tasks), off = useB((s) => s.cancelled ?? NONE);
  return useMemo(() => {
    const of = (state: Task['state']) => tasks.filter((t) => t.state === state);
    return { asking: of('asking'), working: of('working'), next: of('queued'), done: of('done').sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0)), cancelled: off.toReversed(), all: tasks.length };
  }, [tasks, off]);
}

function List() {
  const text = useText();
  const { asking, working, next, done, cancelled, all } = useGroups();
  const open = useOpen();
  const { moreNext, moreDone, moreOff } = view.use((v) => v);
  const first = useB((s) => s.computers.length === 0);
  const box = useRef<HTMLDivElement>(null);
  const [below, setBelow] = useState(false);

  const look = useCallback(() => {
    const el = box.current;
    if (el) setBelow(el.scrollTop + el.clientHeight < el.scrollHeight - 2);
  }, []);
  useLayoutEffect(() => { if (box.current) slide(box.current); });
  useLayoutEffect(() => {
    const el = box.current as HTMLDivElement;
    const seeing = new ResizeObserver(look);
    seeing.observe(el);
    seeing.observe(el.firstElementChild as Element);
    return () => seeing.disconnect();
  }, [look]);

  const active = asking.length + working.length + next.length;
  const many = all >= MANY && active > 0;
  const count = (n: number) => many || active === 0 ? n : 0;
  // Keep the expanded task visible.
  const cut = (list: Task[], few: number, more: boolean) => !many || more || list.length <= few ? list : list.filter((t, i) => i < few || t.id === open);
  const nextShown = cut(next, FEW_NEXT, moreNext), doneShown = cut(done, FEW_DONE, moreDone);
  const offShown = moreOff || cancelled.length <= FEW_OFF ? cancelled : cancelled.filter((t, i) => i < FEW_OFF || t.id === open);

  return (
    <div className={`list ${below ? 'below' : ''}`} ref={box} onScroll={look} role="navigation" aria-label={text.side.list}>
      <div>
        {all === 0 && !cancelled.length && <p className="empty">{first ? text.side.emptyFirst : text.side.empty}</p>}
        <Group name="asking" title={text.side.asking} tasks={asking} count={0} />
        <Group name="working" title={text.side.working} tasks={working} count={count(working.length)} />
        <Group name="next" title={text.side.next} tasks={nextShown} count={count(next.length)} hint={text.side.nextHint}>
          {many && next.length > FEW_NEXT && <More hidden={next.length - nextShown.length} open={moreNext} onClick={() => view.set({ moreNext: !moreNext })} />}
        </Group>
        <Group name="done" title={text.side.done} tasks={doneShown} count={count(done.length)} onTitle={() => go({ kind: 'results' })}>
          {many && done.length > FEW_DONE && <More hidden={done.length - doneShown.length} open={moreDone} onClick={() => view.set({ moreDone: !moreDone })} />}
        </Group>
        <Group name="cancelled" title={text.side.cancelled} tasks={offShown} count={0}>
          {cancelled.length > FEW_OFF && <More hidden={cancelled.length - offShown.length} open={moreOff} onClick={() => view.set({ moreOff: !moreOff })} />}
        </Group>
      </div>
    </div>
  );
}
const useOpen = () => { const at = view.use((v) => v.at); return useB((s) => openTask(s, at)); };

function More({ hidden, open, onClick }: { hidden: number; open: boolean; onClick: () => void }) {
  const text = useText();
  return <Button className="more" aria-expanded={open} onClick={onClick}>{open ? text.side.less : text.side.more(hidden)}<Icon name={open ? 'chevron-up' : 'chevron-down'} size={14} /></Button>;
}

function Group({ name, title, tasks, count, hint, onTitle, children }: {
  name: string; title: string; tasks: Task[]; count: number; hint?: string; onTitle?: () => void; children?: ReactNode;
}) {
  const text = useText();
  if (!tasks.length) return null;
  const heading = <>{title}{count > 0 && <b>{count}</b>}</>;
  return (
    <section aria-label={title}>
      <h5>{onTitle ? <Button className="heads" title={text.side.seeAllDone} onClick={onTitle}>{heading}</Button> : heading}{hint && <span>{hint}</span>}</h5>
      {tasks.map((t) => <Row key={t.id} task={t} group={name} />)}
      {children}
    </section>
  );
}

/** An empty flag means unassigned. Use the same partial completion mark as the card. */
export function Mark({ task }: { task: Task }) {
  const flag = useB((s) => s.computers.find((c) => c.id === task.computer)?.flag ?? null);
  return task.state === 'done' ? <Icon name={statusOf(task) === 'ended' ? 'circle-minus' : 'check'} /> : task.state === 'cancelled' ? <Icon name="x" /> : <Flag of={flag} />;
}

const clockOf = (at: number) => { const d = new Date(at); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

const Row = memo(function Row({ task, group }: { task: Task; group: string }) {
  const text = useText();
  const open = useOpen() === task.id;
  const lit = view.use((v) => v.lit === task.id);
  const lifted = dragging.use((d) => d.task === task.id);
  const control = useB((s) => s.computers.find((c) => c.task === task.id)?.control ?? 'ai');
  const turning = useTurning(useB((s) => task.state === 'done' || task.state === 'queued' ? undefined : s.computers.find((c) => c.task === task.id)));
  const clock = useB((s) => task.steady ? s.computers.find((c) => c.task === task.id)?.clock ?? null : null);
  const trouble = useB((s) => s.trouble);
  const { state } = task;
  const [grow] = useState(!open);

  const redone = (t: Task, why: 'restarted' | 'moved') => t.steady ? text.side.goesOn[why] : t.leaves?.includes('deed') ? text.side.seeFirst[why] : text.side[why];
  const stopped = state === 'working' && (control !== 'ai' || trouble !== null);
  const sub = state === 'asking' ? task.question?.text
    : state === 'working' && turning ? text.computers.turning[turning.to] : state === 'working' ? (stopped ? (task.steady ? text.side.still : text.side.stalled(stepNo(task))) : task.redo && (task.steady ? !task.steady.now : task.steps[0]?.state === 'doing') ? redone(task, task.redo) : task.steady ? doingNow(taskText(task, text), task.steady) : task.line)
      : state === 'queued' && task.redo ? redone(task, task.redo) : '';
  const end = state === 'asking' ? <i className="dot" />
    : state === 'working' ? (task.steady ? <Clock clock={clock} before={task.steady.before} /> : `${stepNo(task)}/${task.steps.length}`)
      : (state === 'done' || state === 'cancelled') && task.finishedAt ? clockOf(task.finishedAt) : task.waitsFor ? text.side.waitsFor(task.waitsFor.name) : '';
  const drag = state === 'queued' && task.kind === 'work';

  return (
    <div data-task={task.id} data-group={group} title={drag && !open ? text.task.drag : undefined}
      className={`task ${sub || open ? 'live' : ''} ${state === 'asking' ? 'need' : ''} ${open ? 'open' : ''} ${lit ? 'lit' : ''} ${lifted ? 'lift' : ''} ${drag ? 'can-drag' : ''}`}
      onPointerDown={drag ? (e) => startDrag(e, task) : undefined}>
      <Button className="hit ln name" aria-expanded={open} onClick={() => go(open ? { kind: 'all' } : { kind: 'task', id: task.id })}>
        <i><Mark task={task} /></i><span>{task.title}</span><small>{end}</small>
      </Button>
      {sub && !open && <p className="sub">{sub}</p>}
      {state === 'asking' && !open && <><Command task={task} /><Answers task={task} /></>}
      <Fold open={open} grow={grow}><Body task={task} control={control} trouble={trouble} /></Fold>
    </div>
  );
});

/** Collapse long commands until expanded. */
export function Command({ task }: { task: Task }) {
  const text = useText();
  const [all, setAll] = useState(false);
  const command = task.question?.command;
  if (!command) return null;
  return <Button className={`cmd ${all ? 'all' : ''}`} aria-expanded={all} aria-label={text.task.command} title={all ? undefined : text.task.command} onClick={() => setAll(!all)}><code>{command}</code><Icon name="chevron-down" size={13} /></Button>;
}

/** Block clicks for 800 ms when a new question slides under the pointer. */
let pressed = { task: '', at: -Infinity };
function meant(task: string): boolean {
  const now = performance.now(), ok = pressed.task === task || now - pressed.at > 800;
  if (ok) pressed = { task, at: now };
  return ok;
}

/** Quick answers. */
export function Answers({ task, flat = false }: { task: Task; flat?: boolean }) {
  const text = useText();
  const said = view.use((v) => v.answering[task.id]);
  if (!task.question) return null;
  const { kind, options } = task.question;
  // Disabled buttons must still intercept clicks intended for this row.
  const held = said === undefined ? undefined : { pointerEvents: 'auto' } as const;
  // Wait for the guest before accepting another answer.
  const answer = (o: string) => {
    if (!meant(task.id)) return;
    view.set({ answering: { ...view.get().answering, [task.id]: o } });
    void call('answer', { task: task.id, text: o }).finally(() => { if (pressed.task === task.id) pressed.at = performance.now(); const { [task.id]: _, ...rest } = view.get().answering; view.set({ answering: rest }); });
  };
  return (
    <div className={`pick ${flat ? 'flat' : ''}`}>
      {kind === 'ask'
        ? options.map((o) => <Button key={o} className="b s" disabled={said !== undefined} style={held} aria-busy={said === o} onClick={() => answer(o)}>{said === o && <Spin />}{text.chat.option(o)}</Button>)
        : <><Act className="b s" name="retry" args={{ task: task.id }} doing={kind === 'limit' ? text.task.goingOn : text.task.again} onClick={() => meant(task.id)}>{kind === 'limit' ? text.task.goOn : text.task.retry}</Act>
          <Act className="b s" name="cancel" args={{ task: task.id }} doing={text.task.cancelling} onClick={() => meant(task.id)}>{text.task.drop}</Act></>}
    </div>
  );
}

/** Ongoing tasks show the current action instead of a step count. */
export const doingNow = (text: ReturnType<typeof useText>, { now }: Steady, stopped = false): string => now ? (stopped ? text.task.was(now) : text.task.now(now)) : text.task.begins;

function Line({ mark, className, children, end }: { mark: ReactNode; className: string; children: ReactNode; end?: ReactNode }) {
  return <div className={`ln ${className}`}><i>{mark}</i><span>{children}</span><small>{end}</small></div>;
}

function Body({ task, control, trouble }: { task: Task; control: Computer['control']; trouble: Trouble | null }) {
  const text = useText();
  const used = useB(s => s.spent?.[task.id]);
  const count = task.byCalls && text.task.calls(task.byCalls.calls, task.byCalls.stop, used);
  const { state } = task;
  if (state === 'queued') return <Queued task={task} />;
  // Show a pause at the last step.
  if (state === 'cancelled') return (
    <>
      {task.steps.length ? task.steps.map((s, i) => <StepLine key={i} step={s} control="paused" trouble={null} />) : <p className="sub">{text.task.neverBegan}</p>}
      {task.files.length > 0 && <Files task={task} />}
      <TaskUsed task={task} />
      <div className="pick"><Act className="b s" name="retry" args={{ task: task.id }} doing={text.task.again}>{text.task.retry}</Act></div>
    </>
  );
  if (state === 'done') return <><Rules rules={task.rules} ok={!task.steady} unseen={task.result?.unsure?.rules ?? []} />{task.files.length > 0 && <Files task={task} />}<TaskUsed task={task} /></>;

  // A question can arrive before the first step.
  if (state === 'asking' && (!task.steps.length || task.steady)) return (
    <>
      <p className="sub">{task.question?.text}</p>
      <Command task={task} /><Answers task={task} />
      {task.steady && task.steps.length ? <><hr />{task.steady.did ? <p className="sub">{text.task.did(task.steady.did)}</p> : null}<p className="sub">{count ?? text.task.spent(task.steady.usd, task.steady.stopAt)}</p></> : <>
        <Rules rules={task.rules} />
        <TaskUsed task={task} />
        {!canCancelInAnswer(task) && <div className="pick"><Act className="b g s" name="cancel" args={{ task: task.id }} doing={text.task.cancelling}>{text.task.cancel}</Act></div>}</>}
    </>
  );
  const asks = task.steps.findIndex((s) => s.state === 'asking');
  const show = (steps: Step[]) => steps.map((s, i) => <StepLine key={i} step={s} control={control} trouble={trouble} />);
  const { steady } = task;
  if (steady) return (
    <>
      <StepLine step={{ text: doingNow(taskText(task, text), steady, control !== 'ai' || trouble !== null), state: 'doing', note: steady.did ? taskText(task, text).task.did(steady.did) : null }} control={control} trouble={trouble} />
      <hr /><p className="sub">{text.task.until(steady.until)}</p>
      <p className="sub">{count ?? text.task.spent(steady.usd, steady.stopAt)}</p>
      {steady.looked && <p className="sub">{text.task.looked(clockOf(steady.looked.at), steady.looked.said)}</p>}
      <TaskUsed task={task} />
      <div className="pick"><Act className="b s" name="cancel" args={{ task: task.id }} doing={text.task.stopping}>{text.task.stop}</Act></div>
    </>
  );
  return (
    <>
      {asks < 0 ? show(task.steps) : <>{show(task.steps.slice(0, asks + 1))}<Command task={task} /><Answers task={task} />{show(task.steps.slice(asks + 1))}</>}
      {task.kind === 'setup' ? <><hr /><p className="sub">{text.task.setupNote}</p>
        {task.computer && !canCancelInAnswer(task) && <div className="pick"><Act className="b g s" name="cancel" args={{ task: task.id }} doing={text.task.cancelling}>{text.task.cancel}</Act></div>}</> : task.files.length > 0 && <Files task={task} />}
      <TaskUsed task={task} />
    </>
  );
}

function StepLine({ step, control, trouble }: { step: Step; control: Computer['control']; trouble: Trouble | null }) {
  const [kind, mark] = step.state === 'todo' ? ['s0', <b key="m" className="rest" />]
    : step.state === 'done' ? ['s2', <Icon key="m" name="check" />]
      : step.state === 'sent-back' ? ['s3', <Icon key="m" name="undo-2" />]
        : step.state === 'asking' ? ['s4', <i key="m" className="dot" />]
          : control === 'you' ? ['s5', <Icon key="m" name="pause" size={14} />]
            : control === 'paused' || trouble ? ['s6', <Icon key="m" name="pause" size={14} />] : ['s1', <Spin key="m" />];
  return <Line className={`st ${kind as string}`} mark={mark}><b className="what">{step.text}</b>{step.note && <em>{step.note}</em>}</Line>;
}

function Rules({ rules, ok = false, unseen = [] }: { rules: string[]; ok?: boolean; /** Skip ticks for unverified rules. */ unseen?: number[] }) {
  const text = useText();
  if (!rules.length) return null;
  return <><h6>{text.task.rules}</h6>{rules.map((r, i) => <Line key={r} className="st" mark={ok && !unseen.includes(i) ? <Icon name="check" /> : <b className="ring" />}>{r}{unseen.includes(i) && <em>{text.task.unseen}</em>}</Line>)}</>;
}

function Files({ task }: { task: Task }) {
  const text = useText();
  return (
    <><hr />{task.files.map((f) => (
      <Line key={f.id} className="st f" mark={<Icon name={fileIcon[f.kind]} />}
        end={f.state === 'ready' ? <Button className="get" aria-label={text.task.saveFile(f.name)} title={text.task.saveFile(f.name)} onClick={() => void report(bridge.saveFiles([f.id]))}><Icon name="download" size={15} /></Button>
          : text.task.file[f.state === 'fixing' && task.state === 'asking' ? 'waiting' : f.state]}>
        {f.name}
      </Line>
    ))}{task.state === 'done' && task.result?.screen && <Shot />}</>
  );
}

/** An action can leave files as well as a final screen. */
function Shot() {
  const text = useText();
  const on = view.use((v) => v.shot);
  return <Button className="ln st f see-shot" aria-pressed={on} onClick={() => view.set({ shot: !on })}><i><Icon name="image" /></i><span>{text.task.seeScreen}</span><small /></Button>;
}

function Queued({ task }: { task: Task }) {
  const text = useText();
  const computers = useB((s) => s.computers);
  const options = [{ id: '', name: text.box.byBoss }, ...computers.map((c) => ({ id: c.id, name: c.name }))];
  const cancel = <Act className="b g s" name="cancel" args={{ task: task.id }} doing={text.task.cancelling}>{text.task.cancel}</Act>;
  if (task.kind === 'setup') return <p className="sub">{task.brief}</p>;
  return (
    <>
      {task.brief && <p className="sub">{task.brief}</p>}
      <div className="give"><span>{text.task.giveTo}</span>
        <Select label={text.task.giveTo} wide value={task.computer ?? ''} options={options} onPick={(id) => void call('assign', { task: task.id, computer: id || null })} /></div>
      <Rules rules={task.rules} />
      <TaskUsed task={task} />
      <div className="pick"><Act className="b s" name="promote" args={{ task: task.id }} doing={text.task.promoting}>{text.task.promote}</Act>{cancel}</div>
    </>
  );
}

function Rail({ onMore }: { onMore: () => void }) {
  const text = useText();
  const computers = useB((s) => s.computers);
  const { asking, working, next, done } = useGroups();
  const flag = (t: Task) => computers.find((c) => c.id === t.computer)?.flag ?? null;
  return (
    <div className="list" role="navigation" aria-label={text.side.list}>
      {[...asking, ...working].map((t) => (
        <Button key={t.id} className={t.state === 'asking' ? 'badge' : ''} aria-label={t.state === 'asking' ? text.notify.asking(t.title) : t.title} title={t.title} onClick={() => go({ kind: 'task', id: t.id })}>
          <Flag of={flag(t)} />{t.state === 'asking' && <i className="dot" />}
        </Button>
      ))}
      {next.length > 0 && <Button aria-label={text.side.railNext(next.length)} title={text.side.railNext(next.length)} onClick={onMore}><Flag of={null} /><b>{next.length}</b></Button>}
      {done.length > 0 && <Button aria-label={text.side.railDone(done.length)} title={text.side.railDone(done.length)} onClick={() => go({ kind: 'results' })}><Icon name="check" /><b>{done.length}</b></Button>}
    </div>
  );
}
