/** Composer and conversation history. */
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { MOST_TEXT, type Computer, type PickedFiles } from '../contract/index.ts';
import { explain } from '../text/index.ts';
import { bridge, backend, call, findComputer, findTask, go, modelName, now, openTask, useB, useStage, useText, view } from './model.ts';
import { Button, Flag, Icon, Item, Menu, Spin, fileIcon, usePop, useTabFocus, type Pop } from './parts.tsx';
import { Talk } from './chat.tsx';

function attach({ files, fail }: PickedFiles) {
  if (!files.length && !fail) return;
  if (['settings', 'usage'].includes(view.get().at.kind)) go({ kind: 'all' });
  view.set({ files: [...view.get().files, ...files], fail, ...(fail ? { talk: false } : {}) });
}

export function Foot() {
  const stage = useStage();
  const talk = view.use((v) => v.talk);
  const [over, setOver] = useState(false);
  useEffect(() => {
    // Chromium can omit dragleave on cancellation. A live drag keeps sending dragover.
    let timer = 0;
    const clear = () => { clearTimeout(timer); setOver(false); };
    const enter = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      setOver(true);
      clearTimeout(timer);
      timer = window.setTimeout(clear, 1500);
    };
    const off = bridge.onDrop(attach);
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    document.addEventListener('dragover', enter, options);
    document.addEventListener('dragleave', e => { if (!e.relatedTarget) clear(); }, options);
    document.addEventListener('drop', clear, options);
    return () => { off(); events.abort(); clearTimeout(timer); };
  }, []);
  if ((stage === 'settings' || stage === 'usage') && !over) return null;
  return (
    <>
      {talk && <div className="veil" onClick={() => view.set({ talk: false })} />}
      <div className="foot">{talk ? <Talk /> : <Said />}<Box over={over} /></div>
    </>
  );
}

/** Show errors before the latest captain message. */
function Said() {
  const text = useText();
  const stage = useStage();
  const link = backend.use((b) => b.link);
  const fail = view.use((v) => v.fail);
  const heard = view.use((v) => v.heard);
  const creating = view.use((v) => v.create !== null);
  const trouble = useB((s) => s.trouble);
  const provider = useB((s) => s.trouble?.kind === 'key' ? s.providers.find((p) => p.id === (s.trouble as { provider: string }).provider)?.name ?? '' : '');
  const missingKey = useB(s => !s.demo && !s.providers.some(p => p.state !== 'none')
    && (s.computers.length > 0 || s.tasks.length > 0));
  const diskFull = useB(s => s.diskFull);
  const thinking = useB((s) => s.thinking);
  const history = useB(s => !!s.talk.length || !!s.tasks.length || !!s.cancelled?.length);
  const headline = useB((s) => s.headline);
  const line = (key: string, what: ReactNode, act?: ReactNode) => <div className="said" key={key} role="status"><p>{what}</p>{act}</div>;

  if (link === 'lost') return line('link', <><Spin /><span>{text.link.lost}</span></>);
  if (fail) return line('fail', <><Icon name="triangle-alert" /><span>{explain(text, fail)}</span></>, <Button className="b g s" onClick={() => view.set({ fail: null })}>{text.close}</Button>);
  if (diskFull) return line('full', <><Icon name="triangle-alert" /><span>{text.trouble.full}</span></>);
  if (missingKey) return line('missing-key', <><Icon name="triangle-alert" /><span>{text.trouble.missingKey}</span></>,
    <Button className="b s" onClick={() => view.set({ at: { kind: 'settings' } })}>{text.settings.title}</Button>);
  if (trouble?.kind === 'model' || trouble?.kind === 'key') {
    const model = trouble.kind === 'model';
    const message = model ? trouble.first ? text.trouble.first : text.trouble.model(text.models[trouble.role]) : text.trouble.key(provider);
    return line(trouble.kind, <><Icon name="triangle-alert" /><span className={model ? undefined : 'key-error'}>{message}</span></>, <Button className="b s" onClick={() => view.set({ at: { kind: 'settings' } })}>{model ? text.settings.title : text.trouble.keyDo}</Button>);
  }
  if (trouble) return line('offline', <><Icon name="triangle-alert" /><span>{text.trouble.offline}</span></>, <Button className="b s" onClick={() => void call('checkAgain', {})}><Icon name="rotate-cw" size={14} />{text.trouble.offlineDo}</Button>);
  const open = <Button className="b g s" onClick={() => view.set({ talk: true })}><Icon name="chevron-up" />{text.box.talk}</Button>;
  if (thinking) return line('thinking', <><Spin /><span>{text.box.thinking}</span></>, open);
  // Hide earlier messages in the single-computer view.
  const quiet = stage.startsWith('solo:') || stage.startsWith('result:') || stage === 'first';
  if (creating) return null;
  if (!headline || (quiet && !heard)) return history && (!headline || stage === 'first') ? line('history', null, open) : null;
  return line(headline.text, <span>{headline.text}</span>, open);
}

function Box({ over }: { over: boolean }) {
  const text = useText();
  const stage = useStage();
  const reply = view.use(v => v.replyTo);
  const target = useB(s => findTask(s, reply?.id ?? null));
  const stale = !!reply && (!target || target.state !== 'asking' || target.question !== reply.question);
  const draft = view.use((v) => v.draft);
  const files = view.use((v) => v.files);
  const picked = view.use((v) => v.to);
  const seen = stage.startsWith('solo:') ? stage.slice(5) : null;
  const to = picked === undefined ? seen : picked;
  const computer = useB((s) => findComputer(s, to));
  const nobody = useB((s) => s.computers.length === 0);
  const hint = useHint(computer, stage);
  const who = usePop(), models = usePop();
  const boss = useB((s) => modelName(s, 'boss'));
  const input = useRef<HTMLTextAreaElement>(null);
  const [picking, setPicking] = useState(false);
  const tabFocus = useTabFocus();
  const empty = !draft.trim() || stale;

  // Block repeat clicks while the native file picker opens.
  const pick = async () => {
    if (picking) return;
    setPicking(true);
    try {
      attach(await bridge.pickFiles());
    } finally { setPicking(false); }
    input.current?.focus();
  };
  const send = () => {
    if (empty) return;
    if (draft.trim().length > MOST_TEXT) { view.set({ fail: 'too-long' }); return; }
    // A different recipient means this is no longer a reply to the open task.
    const open = openTask(now(), view.get().at);
    const task = picked === undefined || (picked !== null && picked === findTask(now(), open)?.computer) ? open : null;
    const said = { text: draft.trim(), to: reply ? null : computer?.id ?? null, task: reply?.id ?? task, files };
    view.set({ draft: '', files: [], to: undefined, replyTo: null });
    // Restore unsent text unless the user has already typed something else.
    void (reply && !files.length ? call('answer', { task: reply.id, text: said.text }) : call('tell', said)).then((ok) => { if (!ok && !view.get().draft) view.set({ draft: said.text, files, replyTo: reply }); });
    input.current?.focus();
  };

  return (
    <div className={over ? 'box over' : 'box'} onPointerDown={(e) => { if (!(e.target as Element).closest('button,textarea,.pop')) { e.preventDefault(); input.current?.focus(); } }}>
      {reply && <div className="replyto"><Icon name="circle-help" /><span className="gap">{stale ? text.chat.changed : text.chat.reply(target?.title ?? '')}</span>
        <Button className="ic" aria-label={text.chat.clear} onClick={() => view.set({ replyTo: null })}><Icon name="x" /></Button></div>}
      <div className="in">
        <textarea ref={input} {...tabFocus} rows={1} value={draft} placeholder={reply ? text.box.asking : hint} aria-label={text.box.label}
          onChange={(e) => view.set({ draft: e.target.value })}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
      </div>
      <div className="row">
        <Button className={`ic ${picking ? 'on' : ''}`} aria-label={text.box.attach} title={text.box.attach} aria-haspopup="dialog" aria-expanded={picking} onClick={() => void pick()}><Icon name="plus" /></Button>
        {!nobody && !reply && <>
          <Button className={`to ${computer || who.open ? 'on' : ''}`} aria-label={`${text.box.toWhom}${text.label}${computer?.name ?? text.box.byBoss}`} {...who.button}>
            {computer ? <><Flag of={computer.flag} />{computer.name}</> : text.box.byBoss}<Icon name="chevron-down" size={14} /></Button>
          <Who pop={who} to={computer?.id ?? null} onPick={(id) => { view.set({ to: id }); input.current?.focus(); }} />
        </>}
        {files.length > 0 && <span className="chips">{files.map((f) => (
          <span className="chip" key={f.id}><Icon name={fileIcon[f.kind]} /><span>{f.name}</span><Button className="" aria-label={text.box.detach(f.name)} onClick={() => view.set({ files: files.filter((x) => x !== f) })}><Icon name="x" /></Button></span>
        ))}</span>}
        <span className="gap" />
        <Button className={`model ${models.open ? 'on' : ''}`} aria-label={`${text.box.pickModel}${text.label}${boss}`} {...models.button}>{boss}<Icon name="chevron-down" size={14} /></Button>
        <Models pop={models} />
        <Button className={`send ${empty ? 'off' : ''}`} aria-label={text.box.send} title={text.box.send} aria-disabled={empty} onClick={send}><Icon name="arrow-up" size={18} /></Button>
      </div>
    </div>
  );
}

function useHint(computer: Computer | undefined, stage: string): string {
  const { box } = useText();
  const task = useB((s) => findTask(s, computer?.task ?? null));
  // Allow typed answers before a computer is assigned.
  const asked = view.use((v) => v.at.kind === 'task' ? v.at.id : null);
  const waiting = useB((s) => { const t = findTask(s, asked); return t?.state === 'asking' && t.question?.kind === 'ask'; });
  const finished = useB((s) => s.tasks.length > 0 && s.tasks.every((t) => t.state === 'done'));
  if (stage === 'first') return box.first;
  if (computer) {
    if (computer.control === 'you') return box.held;
    if (task?.kind === 'setup') return box.setup;
    if (task?.state === 'asking') return task.question?.kind === 'ask' ? box.asking : box.working(computer.name);
    return task ? box.working(computer.name) : box.idle(computer.name);
  }
  if (waiting) return box.asking;
  if (stage.startsWith('result:')) return box.result;
  return finished ? box.done : box.hint;
}

function Who({ pop, to, onPick }: { pop: Pop; to: string | null; onPick: (id: string | null) => void }) {
  const text = useText();
  const computers = useB((s) => s.computers);
  const tasks = useB((s) => s.tasks);
  const doing = (c: Computer) => {
    const t = tasks.find((x) => x.id === c.task);
    if (t?.kind === 'setup' || c.state === 'starting' || c.state === 'downloading') return text.who.starting;
    if (c.state !== 'on') return text.who[c.state];
    return !t ? text.who.idle : t.state === 'asking' ? text.who.asking : text.who.working(t.title);
  };
  const tick = (on: boolean) => on ? <Icon name="check" /> : <i />;
  return (
    <Menu pop={pop} label={text.box.toWhom} className="who-pop at-box">
      <Item pop={pop} on={to === null} onPick={() => onPick(null)}>{tick(to === null)}<b>{text.box.byBoss}</b><small>{text.who.boss}</small></Item>
      {computers.map((c) => <Item key={c.id} pop={pop} on={to === c.id} onPick={() => onPick(c.id)}>{tick(to === c.id)}<b><Flag of={c.flag} />{c.name}</b><small>{doing(c)}</small></Item>)}
      <div className="sep mi-wrap"><Item pop={pop} onPick={() => view.set({ create: 'debian' })}><Icon name="plus" /><b>{text.who.add}</b></Item></div>
    </Menu>
  );
}

function Models({ pop }: { pop: Pop }) {
  const text = useText();
  const choices = useB((s) => s.choices), using = useB((s) => s.models);
  const catalogs = useB(s => s.catalogs), demo = useB(s => !!s.demo);
  // The shortcut lists tested models for this provider. New models need a trial in Settings.
  const quick = (role: 'boss' | 'hands') => demo ? choices[role] : catalogs[using[role].split(':')[0]!]?.models.filter(m => m[role] &&
    (m.id === using[role] || m.probe === 'pixels' || m.probe === 'thousandths' || role === 'boss' && m.probe === 'tools')) ?? [];
  return (
    <Menu pop={pop} label={text.box.pickModel} className="model-pop at-box">
      {(['boss', 'hands'] as const).map((role) => (
        <div className="col" key={role} role="group" aria-label={text.models[role]}><h4>{text.models[role]}</h4>
          {quick(role).map((m) => <Item key={m.id} pop={pop} on={using[role] === m.id} onPick={() => void call('setModel', { role, model: m.id })}>{m.name}{using[role] === m.id && <Icon name="check" />}</Item>)}</div>
      ))}
      <p><Item pop={pop} onPick={() => view.set({ at: { kind: 'settings' } })}>{text.models.change}</Item></p>
    </Menu>
  );
}
