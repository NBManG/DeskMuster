import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { Message, Task } from '../contract/index.ts';
import { explain } from '../text/index.ts';
import { findComputer, useB, useText, view } from './model.ts';
import { Button, Flag, Icon, Item, Logo, Menu, usePop } from './parts.tsx';
import { Attachments, Card, Label, Tools } from './card.tsx';
import { historyOf, type Row } from './history.ts';
import { Rich } from './rich.tsx';
import './chat.css';

const Bubble = memo(function Bubble({ message: m }: { message: Message }) {
  const to = useB(s => findComputer(s, m.to));
  if (m.from === 'boss') return <div className="entry reply"><Rich text={m.text} /><Tools words={m.text} /></div>;
  return <div className="entry user">
    {m.files && <Attachments files={m.files} />}
    <div className="userline"><div className="bubble">{to && <span className="device"><Flag of={to.flag} />{to.name}</span>}{m.text}</div><Tools words={m.text} /></div>
  </div>;
});
const blank: Task[] = [];
function matches(row: Row, word: string) {
  const { task: t, message: m, replies } = row;
  return [m?.text, t?.title, t?.line, t?.question?.text, t?.result?.answer, t?.result?.summary, ...replies.map(x => x.text),
    ...(t?.steps.map(s => s.text) ?? []), ...(t?.files ?? m?.files ?? []).map(f => f.name)].some(s => s?.toLowerCase().includes(word));
}

export function Talk() {
  const text = useText(), t = text.chat, menu = usePop();
  const talk = useB(s => s.talk), tasks = useB(s => s.tasks), gone = useB(s => s.cancelled ?? blank), thinking = useB(s => s.thinking);
  const lang = useB(s => s.settings.language), fail = view.use(v => v.fail);
  const rows = useMemo(() => historyOf(talk, [...tasks, ...gone]), [talk, tasks, gone]);
  const cards = useMemo(() => rows.flatMap((r, i) => r.task ? [{ task: r.task, i }] : []), [rows]);
  const asks = useMemo(() => cards.filter(x => x.task.state === 'asking'), [cards]);
  const rowKey = useCallback((i: number) => rows[i]?.key ?? 'thinking', [rows]);
  const estimate = useCallback((i: number) => rows[i]?.task ? 150 : 65, [rows]);
  const feed = useRef<HTMLDivElement>(null), [away, setAway] = useState(false);
  const [query, search] = useState<string | null>(null), [selected, select] = useState(0);
  const word = query?.trim().toLowerCase();
  const hits = useMemo(() => word ? rows.flatMap((r, i) => matches(r, word) ? [i] : []) : [], [rows, word]);
  const current = selected % (hits.length || 1);
  const count = rows.length + Number(thinking || !rows.length);
  // eslint-disable-next-line react-hooks/incompatible-library -- Memoizing the list would freeze its scroll position.
  const list = useVirtualizer({
    count, getScrollElement: () => feed.current, estimateSize: estimate,
    getItemKey: rowKey, overscan: 6, anchorTo: 'end', followOnAppend: true, scrollEndThreshold: 36,
    initialRect: { width: 700, height: 600 }, directDomUpdates: true,
  });
  useLayoutEffect(() => { list.scrollToEnd(); feed.current?.focus({ preventScroll: true }); }, [list]);
  const at = hits[current];
  useLayoutEffect(() => { if (at !== undefined) list.scrollToIndex(at, { align: 'center' }); }, [at, list]);
  useLayoutEffect(() => {
    if (menu.open) menu.pop.ref.current?.querySelector<HTMLElement>('.mi')?.focus();
  }, [menu.open, menu.pop.ref]);
  const jump = (i: number) => { search(null); list.scrollToIndex(i, { align: 'center' }); feed.current?.focus({ preventScroll: true }); };
  const step = (by: number) => select((current + hits.length + by) % (hits.length || 1));
  return <section className="conversation" lang={lang} aria-label={t.log} onKeyDown={e => {
    if (e.nativeEvent.isComposing || menu.open) return;
    if (e.key === 'Escape' && query !== null) { e.preventDefault(); search(null); feed.current?.focus(); }
    if (e.ctrlKey && e.key === 'f') { e.preventDefault(); search(''); document.querySelector<HTMLInputElement>('#searchline input')?.focus(); }
  }}>
    <header className="chathead"><Logo /><h1>{text.box.boss}</h1>
      <Button id="tasks" className="" disabled={!cards.length} {...menu.button}>{t.tasks(cards.length)}<Icon name="chevron-down" size={13} /></Button>
      <Menu pop={menu} label={t.tasks(cards.length)}>{menu.open && cards.map(({ task, i }) =>
        <Item key={task.id} pop={menu} onPick={() => jump(i)}>{task.title}<Label task={task} /></Item>)}</Menu>
      <span className="grow" />
      {!!asks.length && <Button className="" id="prompt" onClick={() => jump(asks[0]!.i)}><Icon name="circle-help" size={15} />{t.waiting(asks.length)}</Button>}
      <Button className="toolbtn" title={t.find} aria-label={t.find} onClick={() => search(query === null ? '' : null)}><Icon name="search" /></Button>
      <Button className="toolbtn" title={text.box.closeTalk} aria-label={text.box.closeTalk} onClick={() => view.set({ talk: false })}><Icon name="chevron-down" /></Button>
    </header>
    {query !== null && <div id="searchline" className="flex"><input type="search" aria-label={t.find} autoFocus placeholder={t.query} value={query}
      onChange={e => { search(e.target.value); select(0); }}
      onKeyDown={e => { if (e.nativeEvent.isComposing) return; if (e.key === 'Enter') step(e.shiftKey ? -1 : 1); }} />
      <span id="hits" aria-live="polite">{word && t.hits(current + 1, hits.length)}</span>
      <Button className="toolbtn" disabled={!hits.length} aria-label={t.prev} onClick={() => step(-1)}><Icon name="chevron-up" /></Button>
      <Button className="toolbtn" disabled={!hits.length} aria-label={t.next} onClick={() => step(1)}><Icon name="chevron-down" /></Button>
      <Button className="" onClick={() => search(null)}>{t.cancel}</Button></div>}
    <div className="feed" role="log" tabIndex={0} aria-label={t.log} ref={feed} onScroll={e => {
      const el = e.currentTarget; setAway(el.scrollHeight - el.scrollTop - el.clientHeight > 68);
    }}>
      <div ref={list.containerRef} style={{ position: 'relative' }}>
        {list.getVirtualItems().map(({ index: i, key }) => {
          const r = rows[i];
          return <div key={key} data-index={i} ref={list.measureElement} className={`chatrow ${i === at ? 'matched' : ''} ${i === 0 ? 'first' : r?.task && rows[i - 1]?.task ? 'adjacent' : ''}`}>
            {r?.when && <div className="when">{new Date(r.when).toLocaleString(lang, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</div>}
            {r?.task ? <Card task={r.task} replies={r.replies} /> : r?.message ? <Bubble message={r.message} /> : thinking ?
              <div className="thinking"><Icon name="loader-circle" />{text.box.thinking}</div> : text.box.noTalk}
          </div>;
        })}
      </div>
    </div>
    {away && query === null && <Button className="" id="latest" onClick={() => list.scrollToEnd()}><Icon name="arrow-down" />{t.latest}</Button>}
    {fail && <Button className="failure" role="alert" onClick={() => view.set({ fail: null })}>{explain(text, fail)}<Icon name="x" /></Button>}
  </section>;
}
