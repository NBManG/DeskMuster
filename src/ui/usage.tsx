/** Poll every two seconds while the usage view is open. */
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import type { Computer, Spent, Task, Usage as Got } from '../contract/index.ts';
import type { Text } from '../text/index.ts';
import { MOST_COMPUTERS, OFFICE_MEMORY, bridge, findTask, go, memoryLeft, roomLeft, useB, useText } from './model.ts';
import { Button, Flag, Icon, Logo, flagColor } from './parts.tsx';
import { keep } from './store.ts';

const EVERY = 2000;
// A single computer sample lacks host totals. Keep the last two full readings separately.
const last: Got = { days: [], load: null };
function useUsage<K extends keyof Got>(part: K, computer: string | null = null): Got[K] | null {
  const [got, set] = useState<Got[K] | null>(() => computer === null ? last[part] : null);
  useEffect(() => {
    let on = true, timer = 0;
    const ask = async () => {
      const now = document.hidden ? null : await bridge.usage(computer, part).catch(() => null);
      if (!on) return;
      if (now) {
        if (computer === null) last[part] = now[part];
        set((old) => keep(old, now[part]));
      }
      timer = window.setTimeout(() => void ask(), EVERY);
    };
    void ask();
    return () => { on = false; clearTimeout(timer); };
  }, [computer, part]);
  return got;
}

export function useHint(): { say: string; warn: boolean } {
  const t = useText().usage;
  const usage = useB((s) => s.usage);
  if (usage?.credit != null && usage.credit < 1) return { say: t.creditLow(usage.credit), warn: true };
  if (usage?.memoryLow) return { say: t.memoryLow, warn: true };
  return { say: usage?.today && usage.today.usd !== null ? t.today(usage.today) : '', warn: false };
}

export function TaskUsed({ task }: { task: Task }) {
  const t = useText().usage;
  const spent = useB((s) => s.spent?.[task.id]);
  if (!spent) return null;
  return <>{!task.files.length && <hr />}<div className="ln st f u"><i><Icon name="gauge" /></i><span>{t.inOut(spent)}</span><small>{t.money(spent)}</small></div></>;
}

export function Busy({ computer }: { computer: Computer }) {
  const t = useText().usage;
  const mine = useUsage('load', computer.id)?.machines.find((m) => m.id === computer.id);
  return <small className="busy">{mine && t.busy(mine.cpu, mine.used, computer.spec.memory)}</small>;
}

export function Usage() {
  const text = useText(), t = text.usage;
  const days = useUsage('days'), load = useUsage('load');
  return (
    <div className="scroll"><div className="prefs use"><h2>{t.title}</h2><div className="half">
      <section><h4>{t.ai}</h4><div className="grp"><Ai days={days ?? []} /></div></section>
      <section><h4>{t.pc}</h4><div className="grp"><Pc load={load} /></div></section>
    </div></div></div>
  );
}

// ---- AI --------------------------------------------------------------------------------------------------------------

/** Maximum bar height in screen pixels. */
const TALL = 62;
const nameOf = (names: string[], date: string): string => { const [y = 0, m = 1, d = 1] = date.split('-').map(Number); return names[new Date(y, m - 1, d).getDay()] as string; };

function Ai({ days }: { days: Got['days'] }) {
  const t = useText().usage;
  const summary = useB((s) => s.usage);
  const credit = summary?.credit ?? null;
  // Null follows the current date across midnight.
  const [picked, pick] = useState<string | null>(null);
  const today = days.at(-1)?.date, day = days.find((d) => d.date === picked) ?? days.at(-1);
  const spent = day ? day.all : summary?.today;
  const most = Math.max(...days.map((d) => d.all?.usd ?? 0));
  const name = day && day.date !== today ? nameOf(t.fullDays, day.date) : null;
  return (
    <>
      <div className="big">{credit !== null && <em>{t.credit(credit)}</em>}
        <strong>{spent !== undefined && t.money(spent)}</strong><span>{spent !== undefined && (spent ? t.sum(name, spent) : t.unused(name))}</span></div>
      <div className="days" role="group" aria-label={t.week}>{days.map((d) => {
        const on = d === day, usd = d.all?.usd ?? 0, isToday = d.date === today;
        return (
          <Button key={d.date} className={on ? 'on' : ''} aria-pressed={on} aria-label={t.dayLabel(isToday ? t.todayName : nameOf(t.fullDays, d.date), d.all)} onClick={() => pick(isToday ? null : d.date)}>
            <em>{t.bar(d.all)}</em><i style={{ height: usd ? Math.max(2, usd / most * TALL) : 1 }} /><span>{isToday ? t.todayName : nameOf(t.weekdays, d.date)}</span>
          </Button>
        );
      })}</div>
      {!!day?.rows.length && <Table kind="ai" label={t.ai} head={[t.input, t.output, t.cost]}>
        {day.rows.map(({ who, spent }) => typeof who === 'object' ? <TaskRow key={who.task} id={who.task} spent={spent} />
          : <Row key={who} mark={who === 'boss' ? <b className="boss"><Logo /></b> : <Flag of={null} />} name={t[who]} cells={cells(t, spent)} />)}
      </Table>}
    </>
  );
}
const cells = (t: Text['usage'], s: Spent) => [t.tokens(s.in), t.tokens(s.out), t.money(s)];

function TaskRow({ id, spent }: { id: string; spent: Spent }) {
  const t = useText().usage;
  const task = useB((s) => findTask(s, id));
  const flag = useB((s) => s.computers.find((c) => c.id === task?.computer)?.flag ?? null);
  return <Row mark={<Flag of={task?.result?.flag ?? flag} />} name={task?.title ?? t.gone} cells={cells(t, spent)} onOpen={task ? () => go({ kind: 'task', id }) : undefined} />;
}

function Table({ kind, label, head, children }: { kind: string; label: string; head: string[]; children: ReactNode }) {
  const t = useText().usage;
  return <div className={`tab ${kind}`} role="table" aria-label={label}><div className="th" role="row"><i /><span role="columnheader" aria-label={t.name} />{head.map((h) => <span key={h} role="columnheader">{h}</span>)}</div>{children}</div>;
}
function Row({ mark, name, cells, onOpen }: { mark: ReactNode; name: string; cells: string[]; onOpen?: (() => void) | undefined }) {
  return <div className={onOpen ? 'goes' : ''} role="row"><i aria-hidden="true">{mark}</i><b role="rowheader" title={name}>{onOpen ? <Button className="hit" onClick={onOpen}>{name}</Button> : name}</b>{cells.map((c, k) => <span key={k} role="cell">{c}</span>)}</div>;
}


interface Part { key: string; name: string; color: string | null; cpu: number | null; memory: number | null; disk: number | null }

function Pc({ load }: { load: Got['load'] }) {
  const text = useText(), t = text.usage;
  const computers = useB((s) => s.computers), memory = useB((s) => s.memory), left = useB(memoryLeft), room = useB(roomLeft);
  const parts = computers.map((c): Part => {
    const now = load?.machines.find((m) => m.id === c.id), on = c.state !== 'off' && c.state !== 'failed';
    return { key: c.id, name: c.name, color: flagColor(c.flag), cpu: now?.cpu == null ? null : Math.round(now.cpu), memory: on ? c.spec.memory : null, disk: now?.disk ?? null };
  });
  const ours = (k: 'cpu' | 'memory' | 'disk') => parts.reduce((n, p) => n + (p[k] ?? 0), 0);
  // Assign the rounding remainder to Windows so the rows add up.
  const cpu = load?.cpu == null ? null : Math.max(Math.round(load.cpu), Math.min(100, ours('cpu')));
  const disk = load?.disk ?? null;
  const windows: Part = { key: 'windows', name: t.windows, color: null, cpu: cpu === null ? null : cpu - ours('cpu'), memory: memory.others, disk: disk && Math.max(0, disk.total - disk.free - ours('disk')) };
  const free: Part = { key: 'free', name: t.free, color: null, cpu: cpu === null ? null : 100 - cpu, memory: Math.max(0, left), disk: disk?.free ?? null };
  const all = [windows, ...parts, free];
  const say = (k: 'cpu' | 'memory' | 'disk', p: Part) => p[k] === null ? load || k === 'memory' ? '—' : '' : k === 'cpu' ? t.percent(p.cpu as number) : t.gb(p[k] as number);
  const bar = (k: 'cpu' | 'memory' | 'disk', name: string, end: string) => (
    <><b>{name}</b><Share parts={all.map((p) => ({ key: p.key, color: p.color, size: p[k] ?? 0 }))} tight={k === 'disk'} label={t.barLabel(name, all.filter((p) => p[k] !== null).map((p) => [p.name, say(k, p)]))} /><span>{end}</span></>
  );
  return (
    <>
      <div className="big"><strong>{room > 0 ? t.room(room) : computers.length >= MOST_COMPUTERS ? t.full(MOST_COMPUTERS) : t.noRoom}</strong><span>{t.roomNote(Math.max(0, left), OFFICE_MEMORY)}</span></div>
      <div className="bars">
        {bar('cpu', t.cpu, cpu === null ? '' : t.percent(cpu))}
        {bar('memory', t.memory, t.of(memory.total - Math.max(0, left), memory.total))}
        {bar('disk', t.diskOf(disk?.name ?? ''), disk ? t.of(disk.total - disk.free, disk.total) : '')}
      </div>
      <Table kind="pc3" label={t.pc} head={[t.cpu, t.memory, t.disk]}>
        {all.map((p) => <Row key={p.key} name={p.name} cells={[say('cpu', p), say('memory', p), say('disk', p)]}
          mark={p === windows ? <b className="chip-win" /> : p === free ? <b className="chip-free" /> : <Flag of={computers.find((c) => c.id === p.key)?.flag ?? null} />} />)}
      </Table>
    </>
  );
}

function Share({ parts, tight, label }: { parts: { key: string; color: string | null; size: number }[]; tight: boolean; label: string }) {
  const piece = (p: (typeof parts)[number]) => p.size > 0 && <u key={p.key} className={p.key === 'free' ? 'free' : ''} style={{ flex: p.size, ...(p.color ? { background: p.color } : {}) } as CSSProperties} />;
  const ours = parts.slice(1, -1), sum = ours.reduce((n, p) => n + p.size, 0);
  return <div className={`share ${tight ? 'tight' : ''}`} role="img" aria-label={label}>{piece(parts[0] as (typeof parts)[number])}{sum > 0 && <s style={{ flex: sum }}>{ours.map(piece)}</s>}{piece(parts.at(-1) as (typeof parts)[number])}</div>;
}
