import { memo, useRef, useState } from 'react';
import type { Attachment, Message, Task } from '../contract/index.ts';
import { payment } from '../text/chat.ts';
import { Act } from './act.tsx';
import { Answers, Command, doingNow } from './side.tsx';
import { statusOf, type Status } from './history.ts';
import { bridge, call, findComputer, report, stepNo, useB, taskText, useText, view } from './model.ts';
import { Button, Clock, Flag, Icon, fileIcon, type IconName } from './parts.tsx';
import { Rich } from './rich.tsx';

const marks: Record<Status, IconName> = { done: 'circle-check', run: 'loader-circle', ask: 'circle-help', queued: 'clock-3', cancel: 'circle-minus', stopped: 'circle-stop', failed: 'circle-x', ended: 'circle-minus' };
export function Label({ task }: { task: Task }) {
  const status = statusOf(task);
  return <span className="jobstate"><Icon name={marks[status]} size={15} />{useText().chat.status[status]}</span>;
}

export function Tools({ words, task }: { words: string; task?: Task }) {
  const text = useText(), [copied, set] = useState(false);
  const copy = copied ? text.results.copied : text.results.copy;
  const retry = task && (task.state === 'done' || task.state === 'cancelled');
  return <div className="chattools" onMouseLeave={() => set(false)} onBlur={() => set(false)}>
    <Button className="toolbtn" title={copy} aria-label={copy} onClick={() => { bridge.copyText(words); set(true); }}><Icon name={copied ? 'check' : 'copy'} size={15} /></Button>
    {retry && <Button className="toolbtn" title={text.task.retry} aria-label={text.task.retry} onClick={() => {
      if (task.state === 'cancelled') void call('retry', { task: task.id });
      else void call('tell', { task: task.id, text: text.chat.again, files: [], to: null });
    }}><Icon name="rotate-cw" size={15} /></Button>}
  </div>;
}

export function Attachments({ files }: { files: Attachment[] }) {
  if (!files.length) return null;
  return <div className="userfiles">{files.map((f, i) => <Button key={i} className="userfile" title={f.name} onClick={() => void report(bridge.openFile(f.id))}>
    <Icon name={fileIcon[f.kind]} /><span>{f.name}</span></Button>)}</div>;
}

function Progress({ task }: { task: Task }) {
  const t = useText().chat, [open, set] = useState(false);
  const { steps, state, elapsed } = task, n = stepNo(task);
  const duration = task.finishedAt && elapsed && elapsed >= 1000 ? t.duration(Math.floor(elapsed / 1000)) : undefined;
  if (!steps.length) return state === 'working' && task.line ? <p className="jobbody">{task.line}</p> : null;
  return <>
    <div className="jobline"><Button className="showsteps" aria-expanded={open} onClick={() => set(!open)}>
      <Icon name="chevron-right" size={14} />
      {state === 'working' ? <><span className="desc">{steps[n - 1]?.text || task.line}</span><span className="counter">{n} / {steps.length}</span></>
        : state === 'asking' ? t.passed(steps.filter(s => s.state === 'done').length) : t.steps(steps.length, duration)}
    </Button></div>
    {open && <ol className="jobsteps">{steps.map((s, i) => {
      const past = s.state === 'done', current = s.state === 'doing' || s.state === 'asking';
      return <li key={i} className={past ? 'past' : current ? 'current' : ''}><Icon name={past ? 'check' : current ? marks[statusOf(task)] : 'circle'} size={15} />
        {s.text}{s.note && s.note !== task.question?.text && <small>{s.note}</small>}</li>;
    })}</ol>}
  </>;
}

function Shot({ screen }: { screen: string }) {
  const text = useText(), dialog = useRef<HTMLDialogElement>(null);
  const src = `app://media/${encodeURI(screen)}`;
  return <><Button className="shotbtn" aria-label={text.chat.show} title={text.chat.show} onClick={() => dialog.current?.showModal()}>
    <img alt="" src={src} decoding="async" loading="lazy" /><span className="expand"><Icon name="expand" /></span></Button>
    <dialog ref={dialog} aria-label={text.chat.show}><div className="chathead"><b>{text.chat.show}</b><span className="grow" /><Button className="toolbtn" aria-label={text.close} onClick={() => dialog.current?.close()}><Icon name="x" /></Button></div>
      <img className="picture" src={src} alt={text.chat.show} loading="lazy" /></dialog></>;
}

export const Card = memo(function Card({ task, replies }: { task: Task; replies: Message[] }) {
  const text = useText(), t = text.chat, { state, result, steady, question } = task;
  const c = useB(s => findComputer(s, task.computer)), trouble = useB(s => s.trouble);
  const here = c?.task === task.id, where = result?.where ?? c?.name;
  const asking = state === 'asking' && question, running = state === 'working', closed = state === 'done' || state === 'cancelled';
  const answer = result?.answer || (steady && closed ? steady.far : '') || result?.summary || '';
  const omitted = result?.omitted || task.steps.find(s => s.state === 'todo' && s.note)?.note;
  const screen = result?.screen, spent = useB(s => s.spent?.[task.id]);
  const counted = closed && !!answer && answer === result?.summary; // The stop message already includes the elapsed time and step count.
  return <article className={`entry jobcard ${statusOf(task)}`} aria-label={task.title}>
    <div className="jobhead"><h2>{task.title}</h2><Label task={task} /><span className="grow" />
      {where && <span className="device"><Flag of={result?.flag ?? c?.flag ?? null} />{where}</span>}</div>
    {!steady && task.byCalls && <p className="jobbody">{text.task.calls(task.byCalls.calls, task.byCalls.stop, spent)}</p>}
    {task.waitsFor && <p className="jobbody">{t.waitingFor(task.waitsFor.name)}</p>}
    {asking && <div className="jobbody"><p>{payment(question.text).map((part, i) => i % 2 ? <strong key={i}>{part}</strong> : part)}</p><Command task={task} /></div>}
    {(closed || (steady && (running || asking))) && <div className="steady-row">
      <div className="jobbody grow">
        {steady && running && <p>{doingNow(taskText(task, text), steady, !!trouble || here && c.control !== 'ai')}</p>}
        {/* Ignore the final Chinese full stop when looking for a duplicate note. */}
        {omitted && !result?.omittedInAnswer && !answer.includes(omitted.replace(/。$/, '')) && <p>{omitted}</p>}
        {answer && <Rich text={answer} />}
        {result?.also && <p>{result.also}</p>}
        {steady && <div className="totals">
          {!counted && steady.did != null && <span>{text.task.did(steady.did)}</span>}
          {!counted && <Clock clock={here ? c.clock : null} before={steady.before} />}
          {task.byCalls ? <span>{text.task.calls(task.byCalls.calls, task.byCalls.stop, spent)}</span> : <span title={text.task.spent(steady.usd, steady.stopAt)}>{text.usage.money(spent ?? { usd: steady.usd, about: false })}</span>}
        </div>}
      </div>
      {steady && (running || asking) && <Act className="stop" icon={<Icon name="square" size={13} />} name="cancel" args={{ task: task.id }} doing={text.task.stopping}>{text.task.stop}</Act>}
      {screen && <Shot screen={screen} />}
    </div>}
    {closed && task.files.map(f => <div key={f.id} className="chatfile">
      <span className={`doc ${f.kind === 'doc' ? 'blue' : ''}`}><Icon name={fileIcon[f.kind]} size={22} /></span><div className="grow"><div className="filename" title={f.name}>{f.name}</div></div>
      <Button className="" onClick={() => void report(bridge.openFile(f.id))}>{text.results.open}</Button>
      <Button className="" onClick={() => void report(bridge.saveFiles([f.id]))}><Icon name="download" size={15} />{t.save}</Button>
    </div>)}
    {replies.map(m => m.answerFor ? <div key={m.id}><p className="details">{t.answered(m.text)}</p>{m.files && <Attachments files={m.files} />}</div>
      : m.asks === task.id && asking ? null : <p className="details" key={m.id}>{m.text.slice(m.skip)}</p>)}
    {!steady && <Progress task={task} />}
    {asking && <div className="resolve"><Answers task={task} flat />
      {question.kind === 'ask' && <Button className="" onClick={() => {
        view.set({ replyTo: { id: task.id, question }, to: undefined });
        document.querySelector<HTMLTextAreaElement>('.box textarea')?.focus();
      }}><Icon name="keyboard" />{t.type}</Button>}
    </div>}
    <Tools words={answer || question?.text || task.brief || task.title} task={task} />
  </article>;
});
