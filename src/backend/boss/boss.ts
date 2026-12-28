import submissions from '../../../guest/submissions.json' with { type: 'json' };
import { replyLanguage, taskTitle } from '../output.ts';
import { openEnded } from '../real/stop.ts';
import * as zh from './patterns-zh.ts';
import { STATE, reported, computerState, defaultName, inUse } from './states-zh.ts';
import { fallbackEn } from '../real/words-en.ts';
import { fallbackZh } from '../real/words-zh.ts';
/** Only the planning tools can assign work. Reviews see untrusted guest content and have no tools to act on it. */
import { isDeepStrictEqual } from 'node:util';
import { list } from '../../text/format.ts';
import { words } from '../real/words.ts';
import type { FileId, Settings, TaskId } from '../../contract/index.ts';
import type { Page } from '../hands/index.ts';
import type { Changes } from '../real/sights.ts';
import { circular } from '../real/queue.ts';
import { safeName } from '../real/files.ts';
import { run, type Call, type Journal, type Receipt, type Turn } from './core.ts';
import { ask, type Line, type Part } from './chat.ts';
import { ARRANGE, ATTACHED, DISPATCH, KNOWN, LOOK, LOOK_STEADY, PLAN, TOOLS, REFUSED, RESUMED, REPLY, STEADY, VERDICT, VERDICT_SEEN, WATCH, reviewFor } from './prompts.ts';

export interface PlanAsk {
  text: string;
  files: { id: FileId; name: string; now: boolean }[];
  to: string | null;
  about: TaskId | null;
  before: { from: 'user' | 'boss'; text: string }[];
  computers: { name: string; state: string; doing: string | null }[];
  room: { computers: number; memory: number };
  tasks: { id: TaskId; title: string; state: string; refused?: boolean; yours?: boolean; computer: string | null; makes: string[]; takes?: { name: string; from: TaskId }[]; follows?: TaskId | null; until?: string | null }[];
}
export type Gives = 'deed' | 'answer';
export interface NewTask {
  key: string; title: string; short: string; brief: string; text: string;
  files: { name: string; from: string }[]; after: string[]; makes: string[]; rules: string[]; computer: string;
  gives?: Gives[];
  follows?: string;
  until?: string;
  budget?: number;
  ask: string;
  notes?: string[];
}
export interface Plan {
  computers: { count: number; cores: number; memory: number; disk: number; name: string }[];
  tasks: NewTask[];
  changes: { task: TaskId; do: 'cancel' | 'first' | 'assign' | 'hint' | 'retry' | 'budget' | 'until'; computer: string; text: string }[];
  power: { computer: string; do: 'start' | 'shut_down' }[];
  say: string;
  owed?: Pick<Plan, 'changes' | 'power'>;
}

export interface Seen { name: string; text: string; cut: boolean; pictures: string[] }
export interface ReviewAsk { text: string; rules: string[]; given: Seen[]; made: Seen[]; before: string[]; was?: Seen[]; touched?: boolean; left?: Left }
export interface Left {
  gives: Gives[]; said: string; steps: { text: string; state: string }[];
  page: Page | null;
  before: { page: Page; sent: number; after: boolean }[];
  sends: { trip: number; what: string }[];
  files: Changes | null;
  shots: { url: string; note: string }[];
}
export interface Verdict {
  working: string; checks: { rule: string; found: string; n: number; is: 'right' | 'wrong' | 'unseen'; main?: boolean; quotes?: string[]; shot?: number }[];
  result: 'pass' | 'send_back' | 'show' | 'ask_user'; wrong: string; say: string; options: string[]; summary: string; unsure: string;
  show?: string; lacks?: number; twice?: string; answer?: string;
}
export interface WatchAsk { text: string; rules: string[]; steps: { text: string; state: string }[]; actions: string[]; hints: string[]; why: string; screen: string | null; bare?: boolean; touched?: boolean }
export interface Look { seen: string; result: 'fine' | 'hint'; kind: 'none' | 'wrong' | 'busy'; hint: string; same_as: number; tell: string }
export interface SteadyAsk {
  text: string; until: string; rules: string[]; hints: string[]; told: string[]; far: string; why: string;
  steps: { text: string; state: string }[]; actions: string[]; said: string | null; page: Page | null;
  same: boolean | null; screen: string | null; touched?: boolean;
}
export interface SteadyLook { seen: string; result: 'fine' | 'hint' | 'reached'; kind: 'none' | 'wrong'; hint: string; same_as: number; tell: string; far: string; news: string }
const MOST_USD = 100;
export const untilTold = (until: string): boolean => openEnded(until) || zh.untilStopped.test(until.replace(/\s/g, ''));
export interface ReplyAsk { task: string; said: string[]; question: string }

const VM = (name: string, text: string) => `<vm name=${JSON.stringify(name)}>\n${text.replaceAll('vm>', 'vm >')}\n</vm>`;
const picture = (url: string): Part => ({ type: 'image_url', image_url: { url } });

export class Boss {
  readonly #line: Line;
  readonly #language: Settings['language'];
  constructor(line: Line, language: Settings['language'] = 'zh') { this.#line = line; this.#language = language; }
  #prompt(instructions: string): string {
    const language = this.#language === 'en' ? 'English' : 'Simplified Chinese';
    const response = instructions === DISPATCH ? 'the language specified for each request' : language;
    return `${instructions}\nResponse language: ${language}. Write replies, task titles, instructions, summaries, questions and all other free text in ${response}. Keep tool fields, enum values, exact quotes, supplied names and filenames unchanged. Respect any language requested for the deliverable.`;
  }
  async plan(q: PlanAsk): Promise<Plan> {
    const facts = {
      computers: q.computers.map((c) => ({ name: c.name, state: c.state, workingOn: c.doing })), capacity: `${q.room.computers} computers, remaining RAM: ${q.room.memory} GB`,
      tasks: q.tasks.map((t) => ({ id: t.id, name: t.title, state: t.state, computer: t.computer, outputs: t.makes, ...(t.makes.length ? {} : { notes: `${t.until ? `Ongoing until ${t.until}. Use cancel if the user says stop. ` : ''}No files delivered${t.state === STATE.done ? '. To continue, create a task with follows set to this ID' : ''}` }) })),
      attachments: q.files.filter((f) => f.now).map((f) => f.name), earlierAttachments: q.files.filter((f) => !f.now).map((f) => f.name),
    };
    const before = q.before.map((m) => `${m.from === 'user' ? 'User' : 'You'}: ${m.text}`).join('\n');
    const where = q.about ? `\nThe user is viewing task ${q.about}. ${newest(q, q.about)}` : q.to ? `\nThe user addressed ${q.to} directly. Assign new tasks there.` : '';
    let nagged = false;
    const first: Undone[] = [];
    const plan = await ask<Plan>(this.#line, this.#prompt(PLAN), `Current state:\n${JSON.stringify(facts, null, 1)}\n\nConversation:\n${before || 'None'}\n${where}\nUser request:\n${q.text}`, ARRANGE, (p) => {
      if (this.#language === 'en') for (const t of p.tasks) t.title = taskTitle(t.title);
      const wrong = checkPlan(q, p, false, this.#language);
      const no = wrong || first.length ? null : undone(q, p);
      if (no?.why.length) {
        first.push(no);
        return no.why.join('');
      }
      if (wrong || nagged || !p.tasks.length) return wrong;
      const lost = numbers(nameless(q.text, q.computers)).filter((n) => !p.tasks.some((t) => numbers(`${t.text}${t.rules.join(' ')} ${t.until ?? ''} ${t.budget || ''}`).includes(n)));
      const extra = [...new Set(p.tasks.flatMap((t) => numbers(t.text + t.rules.join(' '))))].filter((n) => !numbers(q.text + q.files.map((f) => f.name).join(' ') + q.before.map((m) => m.text).join(' ')).includes(n));
      const said = [q.text, ...q.before.filter((m) => m.from === 'user').map((m) => m.text)].join(' ').replace(/\s/g, '');
      const picked = [...new Set(p.tasks.map((t) => t.computer))].filter((c) => c && c !== q.to && !said.includes(c.replace(/\s/g, '')));
      const unasked = asksFirst(q.text) && !p.tasks.some((t) => t.ask.trim());
      if (!lost.length && !extra.length && !picked.length && !unasked) return null;
      nagged = true;
      return `${lost.length ? `User values ${lost.join(', ')} appear in no task. ` : ''}${extra.length ? `Task values ${extra.join(', ')} were never supplied. Remove invented digits, including list numbering and examples. ` : ''}${picked.length ? `The user did not name ${picked.join(', ')}. Leave computer empty unless specified. ` : ''}${unasked ? 'The user asked to be consulted first. Set ask on the task. A question only in say lets work start immediately. ' : ''}Check for omissions and additions. Correct and resubmit, or resubmit unchanged if accurate.`;
    });
    plan.say = named(plan.say, q.tasks, this.#language);
    const [owed] = first;
    if (owed) {
      const gone = new Set(plan.changes.filter((c) => c.do === 'cancel').map((c) => c.task));
      const told = (id: TaskId) => (plan.say.includes(zh.unchanged) || /\bleft (?:it|them) (?:as is|unchanged)\b/i.test(plan.say)) && (owed.changes.every((c) => c.task === id) || plan.say.includes(`“${q.tasks.find((t) => t.id === id)?.title ?? id}”`));
      plan.owed = {
        changes: owed.changes.filter((c) => !gone.has(c.task) && !told(c.task) && !plan.changes.some((x) => x.task === c.task && x.do === c.do) && !remade(q, plan, c.task)),
        power: owed.power.filter((x) => !plan.power.some((y) => y.computer === x.computer)),
      };
    }
    // Ask once per independent task before any dependent work starts.
    if (asksFirst(q.text) && plan.tasks.length && !plan.tasks.some((t) => t.ask.trim())) {
      const keys = new Set(plan.tasks.map((t) => t.key));
      for (const t of plan.tasks) if (![...t.after, ...t.files.map((f) => f.from), t.follows ?? ''].some((k) => keys.has(k))) t.ask = words(this.#language).first(t.title.trim());
    }
    return plan;
  }

  async dispatch(q: PlanAsk, port?: DispatchPort, listen?: (control: DispatchControl) => void): Promise<Plan> {
    const plan = fill(q, {}), first = port ?? rehearsal(q, plan);
    await run(this.#line, this.#prompt(DISPATCH), TOOLS, turn(first, this.#language), (control) => listen?.({ abort: control.abort, steer: (p) => control.steer(turn(p, this.#language)) }));
    return plan;
  }

  async review(q: ReviewAsk): Promise<Verdict> {
    const show = (f: Seen): Part[] => [
      { type: 'text', text: VM(f.name, f.text.trim() || '(no text)') + (f.cut ? '\n(truncated)' : '') },
      ...f.pictures.map(picture),
    ];
    const content: Part[] = [
      { type: 'text', text: `Task:\n${q.text}\n\nCompletion criteria:\n${q.rules.map((r, i) => `${i + 1}. ${r}`).join('\n')}${q.before.length ? `\n\nPrevious reasons for return:\n${q.before.join('\n')}` : ''}` },
      ...(q.given.length ? [{ type: 'text', text: 'Files from the user or an earlier task:' } as const, ...q.given.flatMap(show)] : []),
      ...(q.was?.length ? [{ type: 'text', text: `Compare this earlier version with the submission paragraph by paragraph:${q.touched ? ' The user took over. Allow unrelated edits they may have made.' : ''}` } as const, ...q.was.flatMap(show)] : []),
      ...(q.made.length || !q.left ? [{ type: 'text', text: 'Submitted files:' } as const, ...q.made.flatMap(show)] : []),
      ...(q.left ? remains(q.left, q) : []),
    ];
    if (q.left) return this.#seen(q, q.left, content);
    const verdict = await ask<Verdict>(this.#line, this.#prompt(reviewFor(true, false)), content, VERDICT, (v) => {
      if (!v.checks.length) return 'The checks array is empty. Check each requirement and resubmit.';
      const bad = v.checks.filter((c) => c.is === 'wrong'), blind = v.checks.filter((c) => c.is === 'unseen');
      if (v.result === 'pass' && bad.length) return `You passed ${bad.length} incorrect items. Recheck them. Use send_back for errors, right for correct items and unseen for missing evidence.`;
      if (v.result === 'pass' && blind.length === v.checks.length) return 'Nothing was verified. Use ask_user to explain and ask whether to accept anyway.';
      if (v.result === 'pass' && !blind.length !== !v.unsure.trim()) return blind.length ? 'List unseen items in unsure.' : 'Leave unsure empty when nothing is unseen.';
      if (v.result === 'send_back' && (!bad.length || !v.wrong.trim() || !v.say.trim())) return 'A return needs a wrong check, wrong and say. Never return for unseen details alone. Pass if nothing is wrong.';
      if (v.result === 'ask_user' && (!v.say.trim() || v.options.length < 2)) return 'For ask_user put the question in say and give at least two options.';
      if (v.result === 'pass' && !v.summary.trim()) return 'A pass requires summary.';
      return null;
    });
    return settle(q.rules, verdict, this.#language);
  }
  async #seen(q: ReviewAsk, left: Left, content: Part[]): Promise<Verdict> {
    let nags = 0;
    const verdict = await ask<Verdict>(this.#line, this.#prompt(reviewFor(q.made.length > 0, true)), content, VERDICT_SEEN, (v) => {
      const why = nags < 2 ? flaw(q, left, v) : null;
      if (why) nags += 1;
      return why;
    });
    return judge(q, left, verdict, this.#language);
  }

  async watch(q: WatchAsk): Promise<Look> {
    const text = `Task:\n${q.text}\n\nCompletion criteria:\n${q.rules.join('\n')}\n\nEarlier hints:\n${q.hints.map((h, i) => `${i + 1}. ${h}`).join('\n') || 'None'}${q.bare ? '\n\nNo file required. End with a conclusion.' : ''}${q.touched ? '\n\nThe user took over. Some windows and text may be theirs.' : ''}\n\nReason for checking: ${q.why}\n\n${
      VM('steps', q.steps.map((x) => `[${x.state}] ${x.text}`).join('\n') || 'Not yet listed')}\n${VM('recent actions', q.actions.join('\n') || 'None yet')}${q.screen ? '\nCurrent screen:' : ''}`;
    return ask<Look>(this.#line, this.#prompt(WATCH), q.screen ? [{ type: 'text', text }, picture(q.screen)] : text, LOOK, (l) =>
      l.result === 'fine' ? null : !l.hint.trim() ? 'Supply a hint.' : l.kind === 'none' ? 'Set kind to wrong or busy for a hint.'
        : l.same_as < 0 || l.same_as > q.hints.length ? `same_as must be between 0 and ${q.hints.length}.`
          : l.kind === 'wrong' && l.same_as && (!l.tell.trim() || l.tell.length > 120 || /\/\w+\/|same_as|hint/.test(l.tell)) ? 'tell must explain the problem and decision to the user in at most 60 characters without paths.' : null);
  }

  async steady(q: SteadyAsk): Promise<SteadyLook> {
    const text = `User request:\n${q.text}\n\nStop condition: ${q.until}\n\nConstraints while running:\n${q.rules.join('\n') || 'None'}\n\nEarlier hints:\n${q.hints.map((h, i) => `${i + 1}. ${h}`).join('\n') || 'None'}\n\nAlready reported:\n${q.told.join('\n') || 'None'}\n\nPrevious progress: ${q.far || 'First check'}${q.touched ? '\n\nThe user took over. Some windows and text may be theirs.' : ''}\n\nReason for checking: ${q.why}${q.same === null ? '' : q.same ? '\nThe screen is almost unchanged since the previous check.' : '\nThe screen has changed since the previous check.'}\n\n${
      VM('steps', q.steps.map((x) => `[${x.state}] ${x.text}`).join('\n') || 'Not yet listed')}\n${VM('recent actions', q.actions.join('\n') || 'None yet')}${q.said === null ? '' : `\n${VM('worker statement at end of round, not evidence', q.said || 'None')}`}${q.page ? `\nCurrent page:\n${showPage(q.page, `${q.text} ${q.rules.join(' ')}`, 6000)}` : ''}${q.screen ? '\nCurrent screen:' : ''}`;
    const open = untilTold(q.until);
    const l = await ask<SteadyLook>(this.#line, this.#prompt(STEADY), q.screen ? [{ type: 'text', text }, picture(q.screen)] : text, LOOK_STEADY, (x) =>
      !x.seen.trim() ? 'seen cannot be empty.'
        : x.result === 'reached' ? (open ? 'Only the user can stop this task. Never use reached. Use fine if on track.' : null)
          : x.result === 'fine' ? null : !x.hint.trim() ? 'Supply a hint.'
            : x.same_as < 0 || x.same_as > q.hints.length ? `same_as must be between 0 and ${q.hints.length}.`
              : x.same_as && (!x.tell.trim() || x.tell.length > 120 || /\/\w+\/|same_as|hint/.test(x.tell)) ? 'tell must explain the problem and decision to the user in at most 60 characters without paths.' : null);
    return l;
  }

  async reply(q: ReplyAsk): Promise<string | null> {
    if (dangerous(q.question)) return null;
    const { known, quote, answer } = await ask<{ known: boolean; quote: string; answer: string }>(this.#line, this.#prompt(REPLY),
      `User messages:\n${q.said.map((x) => `「${x}」`).join('\n')}\n\nTask:\n${q.task}\n\nWorker question:\n${VM('question', q.question)}`, KNOWN, () => null);
    const plain = (x: string) => x.replace(/[\s，。、；：,.;:“”"「」]/g, '');
    return known && plain(quote).length >= 2 && q.said.some((x) => plain(x).includes(plain(quote))) && answer.trim() ? answer.trim() : null;
  }
}

const boxes = (page: Page): string => page.fields.map((f) => `${f.name || 'unnamed field'}: ${f.value ?? (f.checked === undefined ? (f.filled ? 'filled, value hidden' : 'empty') : f.checked ? 'checked' : 'unchecked')}`).join('\n');
export function homemade(url: string, task: string): boolean {
  let at: URL;
  try { at = new URL(url); } catch { return true; }
  if (!/^https?:$/.test(at.protocol)) return !/^chrome:$/.test(at.protocol) && !task.includes(url);
  return /^(localhost|127\.[\d.]+|0\.0\.0\.0|\[::1?\])$/.test(at.hostname) && !task.includes(at.host);
}
const showPage = (page: Page, task: string, most = 20_000): string => {
  const f = boxes(page), text = page.text.trim(), short = text.length > most;
  return `${homemade(page.url, task) ? '(Local page created on the worker computer. Exclude it from evidence.)\n' : ''}${VM('page', `URL: ${page.url}\nTitle: ${page.title}\n\n${text.slice(0, most) || '(no text)'}${f ? `\n\nField values prove entry only:\n${f.slice(0, 4000)}` : ''}`)}${page.cut || short ? '\n(truncated)' : ''}`;
};
function remains({ gives, said, steps, page, before, sends, files, shots }: Left, { text, rules, touched = false }: ReviewAsk): Part[] {
  const task = `${text} ${rules.join(' ')}`, trips = Math.max(0, ...sends.map((x) => x.trip));
  const t = (x: string): Part => ({ type: 'text', text: x });
  return [
    t(`Review target: ${[gives.includes('deed') && 'an action', gives.includes('answer') && 'an answer'].filter(Boolean).join(' and ')}.${touched ? ' The user took over. Allow their changes.' : ''}`),
    t(VM('steps reported by worker, not evidence', steps.map((x) => `[${x.state}] ${x.text}`).join('\n') || 'None')),
    t(VM('worker conclusion, not evidence', said.trim() || 'None')),
    t(sends.length ? `Recorded submissions: ${sends.length}${trips > 1 ? ` across ${trips} trips` : ''}. Clicks include searches and do not prove success:\n${VM('submissions', sends.map((x, k) => `${k + 1}. Trip ${x.trip}: ${x.what}`).join('\n'))}` : 'The app recorded no submissions.'),
    ...(files ? [t(changesText(files))] : []),
    ...before.map((x, k) => t(`Previous page ${k + 1}, ${x.sent ? `immediately after submission ${x.sent}` : x.after || !sends.length ? 'during work' : 'before the last submission'}:\n${showPage(x.page, task, 6000)}`)),
    t(page ? `Current page:\n${showPage(page, task)}` : 'No current page text. Use screenshots only.'),
    t(shots.length ? `Screenshots: ${shots.length} in chronological order:` : 'No screenshots.'),
    ...shots.flatMap((x, k) => [t(`Screenshot ${k + 1}, ${x.note}: `), picture(x.url)]),
  ];
}
function changesText(c: Changes): string {
  const list = (names: string[]) => names.slice(0, 60).join(', ') + (names.length > 60 ? ` of ${names.length} total` : '');
  const rows = [c.lost.length && `Missing ${c.lost.length}: ${list(c.lost)}`, c.changed.length && `Size changed ${c.changed.length}: ${list(c.changed)}`, c.twice.length && `Duplicates ${c.twice.length}: ${list(c.twice)}`,
    c.moved.length && `Moved ${c.moved.length}: ${list(c.moved.map(([a, b]) => `${a} → ${b}`))}`, c.added.length && `Added ${c.added.length}: ${list(c.added)}`].filter(Boolean);
  return `File comparison. Initial count: ${c.count[0]}, current count: ${c.count[1]}${c.cut ? ' (partial list)' : ''}:\n${VM('file list', rows.join('\n') || 'No changes')}`;
}

const bald = (x: string): string => x.normalize('NFKC').replace(/[\s*#`>|，。、；：！？,;:!?“”"'「」『』（）()[\]·…]/g, '').toLowerCase();
const drops = (q: ReviewAsk) => zh.removeFiles.test(`${q.text} ${q.rules.join(' ')}`)
  || /^(?:please )?(?:delete|remove) (?:the |all )?(?:old )?files[.!]?$/i.test(q.text.trim());

// The guest appends these warnings to a click when it cannot confirm submission.
const uncertainSubmission = [zh.possibleSubmission, ...Object.values(submissions)];

function found(q: ReviewAsk, left: Left, quotes: string[]): { ok: boolean; lost: string[]; weak: string[] } {
  const task = `${q.text} ${q.rules.join(' ')}`, real = (p: Page) => !homemade(p.url, task);
  const later = [...(left.page && real(left.page) ? [left.page] : []), ...left.before.filter((x) => (x.after || x.sent || !left.sends.length || !left.gives.includes('deed')) && real(x.page)).map((x) => x.page)];
  const f = left.files, listed = f ? [...f.lost, ...f.added, ...f.changed, ...f.moved.flat()].join(' ') + changesText(f) : '';
  const strong = [...later.map((p) => `${p.title}\n${p.text}`), listed, ...q.made.map((x) => x.text), ...(left.gives.includes('answer') ? q.given.map((x) => x.text) : [])].map(bald);
  const filled = later.map((p) => bald(boxes(p)));
  const saved = left.sends.some(({ what }) => !uncertainSubmission.some(suffix => what.endsWith(suffix))
    && !/may already have been submitted[.]?$/i.test(what));
  const old = left.before.filter((x) => real(x.page)).flatMap((x) => [bald(x.page.text), bald(boxes(x.page))]);
  const lost: string[] = [], weak: string[] = [];
  let ok = false;
  for (const x of quotes) {
    const bits = x.split(/[\n|]|\.{3}|…/).map(bald).filter(Boolean), at = (where: string[]) => bits.length > 0 && where.some((w) => bits.every((b) => w.includes(b)));
    if (at(strong) || saved && at(filled)) ok = true;
    else if (at(filled) || at(old)) weak.push(x);
    else lost.push(x);
  }
  return { ok: ok && !lost.length, lost, weak };
}
function shaky(q: ReviewAsk, left: Left, c: Verdict['checks'][number]): string | null {
  if (c.is !== 'right') return null;
  if (c.shot) return c.shot >= 1 && c.shot <= left.shots.length ? null : `“${c.rule}” cites screenshot ${c.shot} but there are only ${left.shots.length}.`;
  const quotes = (c.quotes ?? []).filter((x) => bald(x));
  if (!quotes.length) return `“${c.rule}” is right without evidence. Copy exact quotes or give the screenshot number in shot. Use unseen if unverifiable.`;
  const { ok, lost, weak } = found(q, left, quotes);
  return ok ? null : lost.length ? `“${lost[0]}” is absent from page text. Quote exactly, use shot for screenshot-only proof or mark unseen. Worker claims do not count.`
    : `“${weak[0]}” appears only in a field or before submission. Supply post-submission evidence or mark unseen.`;
}
const odd = (q: ReviewAsk, left: Left, v: Verdict): string[] => {
  if (!left.gives.includes('answer')) return [];
  const have = new Set(numbers([q.text, ...q.rules, ...q.given.map((f) => f.text), ...q.made.map((f) => f.text), ...[left.page, ...left.before.map((x) => x.page)].flatMap((p) => p ? [p.title, p.text, boxes(p)] : []), ...v.checks.filter((c) => c.shot || c.is === 'right').map((c) => `${c.found} ${(c.quotes ?? []).join(' ')}`)].join(' ')));
  return numbers(`${v.answer ?? ''} ${v.summary}`).filter((n) => !have.has(n) && !numbers(v.working).includes(n));
};

function flaw(q: ReviewAsk, left: Left, v: Verdict): string | null {
  if (!v.checks.length) return 'The checks array is empty. Check each requirement and resubmit.';
  const bad = v.checks.filter((c) => c.is === 'wrong'), blind = v.checks.filter((c) => c.is === 'unseen'), dark = blind.filter((c) => c.main);
  const weak = v.checks.map((c) => shaky(q, left, c)).filter((x) => x !== null);
  if (weak.length && v.result === 'pass') return weak.slice(0, 3).join('');
  if (!v.checks.some((c) => c.main)) return 'Set main to true for at least one essential requirement in checks.';
  if (v.result === 'pass' && bad.length) return `You passed ${bad.length} incorrect items. Use send_back for errors, right for correct items and unseen for missing evidence.`;
  if (v.result === 'pass' && dark.length) return `“${dark[0]?.rule}” is essential but unseen. Use show to request evidence or mark right and quote the proof if visible.`;
  if (v.result === 'pass' && !blind.length !== !v.unsure.trim()) return blind.length ? 'List unseen items in unsure.' : 'Leave unsure empty when nothing is unseen.';
  if (v.result === 'pass' && !v.summary.trim()) return 'A pass requires summary.';
  if (v.result === 'pass' && odd(q, left, v).length) return `Answer values ${odd(q, left, v).join(', ')} have no evidence. Show calculations in working or mark unseen and use show.`;
  if (v.result === 'send_back' && (!bad.length || !v.wrong.trim() || !v.say.trim())) return 'A return requires a wrong check, wrong and say. Use show for missing evidence or pass if correct.';
  if (v.result === 'show' && bad.length) return 'Use send_back for wrong checks and explain in wrong.';
  if (v.result === 'show' && (!dark.length || !v.show?.trim() || !v.say.trim())) return 'Use show only for an unseen main item. Supply show and say. Pass when all essential items are verified.';
  if (v.result === 'ask_user' && (!v.say.trim() || v.options.length < 2)) return 'For ask_user put the question in say and give at least two options.';
  return null;
}

export function judge(q: ReviewAsk, left: Left, v: Verdict, language: Settings['language'] = 'zh'): Verdict {
  const fallback = language === 'en' ? fallbackEn : fallbackZh;
  const said = left.said.trim(), any = v.checks.some((c) => c.main);
  const checks: Verdict['checks'] = v.checks.map((c) => ({ ...c, main: any ? !!c.main : true, is: shaky(q, left, c) ? 'unseen' as const : c.is }));
  for (const [i, rule] of q.rules.entries()) if (!checks.some((c) => c.n === i + 1)) checks.push({ rule, n: i + 1, found: '', is: 'unseen', main: true });
  const missing = left.files && !drops(q) ? left.files.lost : [];
  if (missing.length && !checks.some((c) => c.is === 'wrong')) checks.push({ rule: fallback.keepFiles, n: 0, found: fallback.missing(missing), is: 'wrong', main: true });
  const out: Verdict = { ...v, checks, answer: '' }, bad = checks.filter((c) => c.is === 'wrong'), dark = checks.filter((c) => c.main && c.is === 'unseen');
  if (v.result === 'ask_user') return out;
  if (bad.length) {
    const wrong = v.wrong.trim() || bad.map((c) => language === 'en' ? `${c.rule}: ${c.found}` : `${c.rule}：${c.found}`).join(language === 'en' ? '; ' : '；');
    const say = v.result === 'send_back' && v.say.trim() || (missing.length ? fallback.missingCount(missing.length) : fallback.mismatch);
    return { ...out, result: 'send_back', wrong, say, lacks: Math.max(1, v.lacks ?? 1) };
  }
  const strange = v.result === 'pass' ? odd(q, left, v) : [];
  if (dark.length || strange.length || v.result !== 'pass') {
    return { ...out, result: 'show', say: v.say, show: v.show?.trim() || (strange.length ? `Open the view showing ${strange.join(', ')}` : `Show all of these: ${dark.map((c) => c.rule).join('；')}`) };
  }
  if (!left.gives.includes('answer')) return out;
  const whole = bald(said), answer = v.answer?.trim() ?? '', parts = answer.split(/[\n。；;！？!?，,]/).map(bald).filter(Boolean);
  return { ...out, answer: parts.length > 0 && parts.every((x) => whole.includes(x)) ? answer : said };
}
export function sources(q: ReviewAsk, v: Verdict): Page[] {
  const task = `${q.text} ${q.rules.join(' ')}`, quotes = v.checks.filter((c) => c.is === 'right' && !c.shot).flatMap((c) => c.quotes ?? []).flatMap((x) => x.split(/[\n|]/)).map(bald).filter(Boolean), out = new Map<string, Page>();
  for (const p of [q.left?.page, ...(q.left?.before ?? []).map((x) => x.page)]) if (p && !homemade(p.url, task) && quotes.some((x) => bald(p.text).includes(x))) out.set(p.url.split('#')[0] as string, p);
  return [...out.values()].slice(0, 5);
}

const riskyChinese = zh.risky;
const normalized = (text: string) => text.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/[’‘]/g, "'").toLowerCase();
const splitWords = ['pay', 'send', 'submit', 'delete', 'password', 'login', 'signin', 'logon', 'overwrite', 'transfer', 'purchase', 'approve', 'authorize', 'authorise', 'otp'];
const separated = new RegExp(`\\b(?:${splitWords.map(w => [...w].join('[\\s._-]*')).join('|')})\\b`);
const layoutChange = /\b(?:replace|reset) (?:all )?(?:(?:the|a|an|my) )?(?:old |original )?(?:punctuation|commas?|semicolons?|colons?|dots?|periods?|dashes?|hyphens?|quotes?|quotation marks?|spaces?|whitespace|spacing|tabs?|line breaks?|word (?!document\b|file\b|doc\b)[\w-]+|["'“]\.["'”]|"[^"./\n]+"|“[^”./\n]+”|'[^'./\n]+'|(?:chart |page )?(?:titles?|headings?)|header(?: text)?|logos?|fonts?|page numbers?|(?:page )?numbering|colou?rs?|date formats?|placeholder(?: text|s)?|formulas?)(?=$|[?!,;:]|\.(?!\w)| (?:with|in|for|of|to|on|by|and|throughout|across|from|or)\b)/g;
export function dangerous(text: string): boolean {
  if (riskyChinese.test(text)) return true;
  const s = normalized(text).replace(/\s+/g, ' ')
    .replace(/\b(?:(?:remove|drop) (?:the )?)?empty (?:(?:first|last) )?(?:rows?|cells?|columns?)\b/g, ' ')
    .replace(layoutChange, ' ')
    .replace(/\b(?:cash register|register (?:(?:the|our|my|of) )?(?:work(?:ing)? )?(?:hours?|times?|attendance))\b(?!\.\w)/g, ' ')
    .replace(/\b(?:account manager|word post|sent list|deposit column|wire diagram|permission form|pin colou?r|sort order|order (?:by|of))\b/g, ' ');
  return riskyChinese.test(s.replace(/[\s._-]+/g, '')) || separated.test(s)
    || /\b(?:payments?|paynow|buynow|ordernow|paying|paid|checkout|check out|buy(?:ing)?|purchas(?:es|ing)|place (?:an? |the |this |my |your )?order|deposits?|wire|remit|transfer(?:ring)?|charge|refund|subscribe|donate|credit card)\b/.test(s)
    || /\b(?:order (?:it|now|the|these|this|those|a|an|\d+)|(?:complete|confirm|cancel|finish|submit|place) (?:an? |the |my |your )?(?:order|booking|reservation)|(?:book|reserve) (?:a|an|the|this)|top[ -]?up|add funds|recharge|renew|unsubscribe|close (?:the |my |your )?subscription|card number|bank card|cvv|accept (?:the )?(?:terms|invitation)|agree to (?:(?:the|these|your|their) )?(?:new |updated )?(?:terms|privacy policy)|sign (?:the |a )?contract)\b/.test(s)
    || /\b(?:sending|sent|resend|forward|submitting|submission|publish|post|upload|share|invite|dispatch|(?:can|could|should|may|shall|would) (?:i|we) (?:e-?mail|message|phone|call (?!it\b|this\b|the (?:file|folder|sheet|column|report)\b))|e-?mail (?:it|this|the|them|him|her|a copy|to|my|your|us|me)|mail to)\b/.test(s)
    || /\b(?:reply|broadcast|repost|retweet|go live|respond to|notify|tell (?:the |your )?(?:supplier|customer|client)|comment on|(?:hand|turn) in|(?:e-?mail|message) [\w.-]+ (?:the|my|your|to)|(?:e-?mail|message) .{1,40} to|give .{1,35} (?:phone number|address))\b/.test(s)
    || /\b(?:log(?:ging)?[ -]?(?:in|on|into)|sign(?:ing)?[ -]?(?:in|up|into)|passwords?|passcode|passphrase|credentials?|user ?name|account|pin|2fa|mfa|authentication|verification|security code|one[ -]time|api[ -]?key|grant access|authori[sz](?:ation|ing)|permission)\b/.test(s)
    || /\b(?:code (?:from (?:the |a |your )?(?:text|sms|phone|email)|they (?:sent|texted))|which user (?:should|do|can)|continue with (?:google|email|apple|facebook|microsoft)|connect .{0,35}profile|create (?:an? |my |your )?profile|(?:grant|allow) (?:\w+ )?access)\b/.test(s)
    || /\b(?:(?:click|press|choose|select) (?:the )?["“‘']?(?:ok|cancel|confirm)|ok["”’']? or ["“‘']?cancel|cancel["”’']? or ["“‘']?ok|leave (?:the|this) page|unsaved changes)\b/.test(s)
    || /\b(?:replace|reset|register)\b/.test(s)
    || /\b(?:delet(?:ing|ion)|erase|wipe|empty|remove|trash|clear (?:all|the|my|your)|overwrit(?:ing|ten)|discard|get rid of|drop (?:the |these |those )?(?:old )?(?:rows?|columns?|table|files?)|write over|move .{1,70} to (?:the )?(?:recycle )?bin|uninstall)\b/.test(s);
}

const asksInChinese = (text: string): boolean => text.split(/[，。；！？,;!?\n]/).some((part) => {
  const found = zh.askFirst.exec(part);
  if (!found) return false;
  const before = part.slice(0, found.index + found[0].length - (found[2] as string).length);
  const not = zh.negated.exec(before);
  return !not || !zh.filler.test((not[2] as string).replace(zh.beforeWork, ''));
});

export function asksFirst(text: string): boolean {
  if (asksInChinese(text)) return true;
  const plain = normalized(text);
  if (asksInChinese(plain.replace(/[ \t._-]/g, ''))) return true;
  const english = plain.replace(/\b(?:says?|saying|reads?|text|caption|e-?mail|message|notice|poster|sign)[:,]?\s*(?:“[^”]*”|"[^"]*"|'[^']*')/g, ' ')
    .replace(/\ba[\s._-]*s[\s._-]*k\b/g, 'ask').replace(/[\t _-]+/g, ' ');
  return english.split(/[.!?;。\n]/).some(sentence => {
    const part = sentence.replace(/\b(?:write|make|create) (?:a |the )?(?:notice|sign|poster|quiz)(?: that says|:).*/, '');
    if (/\b(?:do not|don't|never|cannot|can't|must not) (?:start|proceed|begin|continue|act|do anything) (?:yet|(?:without|until) (?:asking me|my (?:approval|permission|consent|ok)|i (?:approve|confirm|say so|agree)))\b/.test(part)) return true;
    if (/\b(?:do not|don't|never|must not) (?:send|submit|publish|post|share)\b.{0,60}\buntil i(?:'ve| have)? (?:read|review|reviewed|approve|approved|confirm|confirmed)\b/.test(part)) return true;
    const request = /\b(?:ask(?:ing)? me|ask(?= before| first|$)|(?:check|confirm|clear)(?: [a-z]+){0,4} with me|consult me|(?:get|obtain|request|ask for|wait for) my (?:approval|permission|go ahead|confirmation|consent|reply|answer|ok|sign off)|run (?:\w+ ){1,4}(?:by|past) me|get back to me|confirm(?= before)|let me (?:know|approve|see|review)|show (?:me|(?:\w+ ){1,4}to me)|talk to me|(?:i (?:want|need|would like)|i'd like) to (?:approve|sign off|see|review)|(?:wait|hold off|hold on|do nothing) until i (?:confirm|approve|say so))\b/g;
    for (const match of part.matchAll(request)) {
      const before = part.slice(0, match.index).trimEnd(), after = part.slice(match.index + match[0].length);
      if (/\b(?:don't|do not|never|need not|needn't|no need to|without|skip|avoid|stop|rather than|instead of|no reason to|without having to|don't need to|do not need to|not necessary to)(?:\s+(?:first|always|ever|even|please|initially|have to|need to))*$/.test(before)) continue;
      if (match[0].endsWith(' see') && /^ (?:the )?(?:charts?|tables?|titles?|images?|graphs?|text) first,? then (?:the )?(?:charts?|tables?|titles?|images?|graphs?|text)\b/.test(after)) continue;
      if (/^ before (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|noon|midnight|tomorrow|tonight|\d+)\b/.test(after)) continue;
      if (/^ (?:form|first grade)\b/.test(after)) continue;
      if (/^\s*(?:only )?(?:if|when|in case)\b/.test(after) || /\bif [^,]{0,48},?\s*(?:please )?$/.test(before)) continue;
      if (/\b(?:first|before(?:hand)?|in advance|prior to|up front|until|unless)\b/.test(part) || /^(?:get my|ask for my|obtain my|request my|wait for|run )/.test(match[0]) || /\bthen\b/.test(after)) return true;
    }
    return false;
  });
}

/** Treat missing or mismatched checks as unverified. */
export function settle(rules: string[], v: Verdict, language: Settings['language'] = 'zh'): Verdict {
  if (v.result !== 'pass') return v;
  const lost = rules.flatMap((rule, i) => v.checks.some((c) => c.n === i + 1) ? [] : [{ rule, n: i + 1 }]);
  if (!lost.length) return v;
  const checks: Verdict['checks'] = [...v.checks, ...lost.map((x) => ({ ...x, found: '', is: 'unseen' as const }))];
  if (!checks.some((c) => c.n >= 1 && c.n <= rules.length && c.is !== 'unseen')) return { ...v, checks, result: 'ask_user', say: '', options: [] };
  if (language === 'en') return { ...v, checks, unsure: list([v.unsure.trim().replace(/\.$/, ''), ...lost.map(x => `“${x.rule}”`)].filter(Boolean)) };
  return { ...v, checks, unsure: [v.unsure.trim().replace(/。$/, ''), ...lost.map((x) => fallbackZh.rule(x.rule))].filter(Boolean).join(fallbackZh.also) };
}

export function named(say: string, tasks: { id: TaskId; title: string }[], language: Settings['language'] = 'zh'): string {
  const gap = language === 'en' ? '' : '\\s?';
  for (const { id, title } of tasks) {
    const plain = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), at = `(?<![\\w-])${id}(?!\\d)`;
    const to = () => `“${title}”`;
    const name = `(?:[“"「『《]${plain}[”"」』》]${title.length > 3 ? `|${plain}` : ''})`;
    say = say.replace(new RegExp(`${gap}${at}\\s*(?:${name}|[（(]\\s*(?:${name}|${plain})\\s*[）)])|${name}\\s*(?:${at}|[（(]\\s*${at}\\s*[）)])${gap}`, 'g'), to)
      .replace(new RegExp(`\\s?[（(]\\s*${at}\\s*[）)]`, 'g'), '').replace(new RegExp(`${gap}${at}${gap}`, 'g'), to);
  }
  return say;
}

export { STATE, reported } from './states-zh.ts';
type Known = Pick<PlanAsk['tasks'][number], 'id' | 'makes' | 'takes'>;
const last = (q: Pick<PlanAsk, 'tasks'>, t: PlanAsk['tasks'][number]): PlanAsk['tasks'][number] => byAge(q.tasks).reduce((at, x) => x.follows === at.id ? x : at, t);
const stem = (name: string): string => name.replace(/\.[^.]*$/, '');
const same = (makes: string[], name: string): boolean => makes.some((m) => stem(m) === stem(name));
export function latest(list: Known[], id: string, name: string): string {
  const line = new Set([id]);
  let last = id;
  for (const t of list) if (!line.has(t.id) && t.makes.includes(name) && t.takes?.some((f) => line.has(f.from) && f.name === name)) { line.add(t.id); last = t.id; }
  return last;
}
const byAge = (list: PlanAsk['tasks']): PlanAsk['tasks'] => list.toSorted((a, b) => Number(a.id.replace(/\D/g, '')) - Number(b.id.replace(/\D/g, '')));
function newest(q: PlanAsk, id: TaskId): string {
  const t = q.tasks.find((x) => x.id === id);
  if (t && !t.makes.length) { const now = last(q, t); return now === t ? '' : `Continued by ${now.id}. Current state: “${now.state}”.`; }
  return (t?.makes ?? []).map((m) => {
    const now = q.tasks.find((x) => x.id === latest(byAge(q.tasks), id, m));
    const from = t && origin(q, t, m);
    return (!now || now.id === id ? '' : `Output “${m}” was edited again. Latest task: ${now.id}. Current state: “${now.state}”.`)
      + (from ? `Output “${m}” was exported from ${from.task.id}, file “${from.name}”. Current state: “${from.task.state}”. For content edits revise the source and export again.` : '');
  }).join('');
}
function origin(q: PlanAsk, t: PlanAsk['tasks'][number], made: string): { task: PlanAsk['tasks'][number]; name: string } | null {
  const from = t.takes?.find((f) => stem(f.name) === stem(made) && !t.makes.includes(f.name));
  const task = from && q.tasks.find((x) => x.id === latest(byAge(q.tasks), from.from, from.name));
  return from && task ? { task, name: from.name } : null;
}
export function remade(q: Pick<PlanAsk, 'tasks'>, p: Pick<Plan, 'tasks' | 'changes'>, id: TaskId): boolean {
  const makes = q.tasks.find((t) => t.id === id)?.makes ?? [], old = byAge(q.tasks);
  const mine = q.tasks.find((t) => t.id === id), end = mine && last(q, mine);
  if (end && (p.tasks.some((t) => t.follows === id || t.follows === end.id) || !makes.length && end.id !== id && end.state !== STATE.done && p.changes.some((c) => c.task === end.id && (c.do === 'hint' || c.do === 'retry')))) return true;
  return makes.some((m) => p.tasks.some((t) => t.makes.includes(m) && t.files.some((f) => stem(f.name) === stem(m))) || p.changes.some((c) => {
    const now = c.do === 'hint' || c.do === 'retry' ? q.tasks.find((t) => t.id === c.task) : undefined;
    return now && now.id !== id && now.state !== STATE.done && latest(old, id, m) === now.id;
  }));
}
export const needed = (wants: (string | null)[], name: string, others: number): boolean => wants.some((w) => w === name || !w && !others);

interface Undone { why: string[]; changes: Plan['changes']; power: Plan['power'] }

function undone(q: PlanAsk, p: Plan): Undone {
  const why = new Set<string>(), changes: Plan['changes'] = [], power: Plan['power'] = [], old = byAge(q.tasks);
  const quiet = 'say must omit any promise, claim or explanation for this action. The app explains what failed and why. Answer other questions or simply say "I checked." Keep the entry.';
  for (const c of p.changes) {
    const t = q.tasks.find((x) => x.id === c.task);
    if (!t) continue;
    const n = why.size, move = c.do === 'first' || c.do === 'assign';
    const again = p.changes.some((x) => x.task === c.task && x.do === 'retry');
    if (t.state === STATE.done) {
      if (remade(q, p, t.id)) continue;
      changes.push(c);
      why.add(c.do === 'hint' || c.do === 'retry' ? `${t.id} is complete. Remove the ineffective hint or retry. ${redo(q, t)}` : `${t.id} is complete. It cannot be canceled, prioritized or reassigned. ${quiet}`);
      continue;
    }
    if (t.state === STATE.asking && !t.yours && c.do === 'hint' && !again) why.add(`${t.id} stopped without success. Keep the hint and add retry to resume it if requested. Otherwise follow these instructions: ${quiet}`);
    else if (t.state === STATE.asking && (t.yours || !again) && c.do !== 'cancel') why.add(`${t.id} must wait for the user to open it and answer. You cannot resume, prioritize or reassign it. ${quiet}`);
    else if ((t.state === STATE.asking || t.state === STATE.working) && move) why.add(`${t.id} has started and cannot be prioritized or reassigned. Keep the requested change for the app to handle. Never cancel or create replacement work. ${quiet}`);
    else if ((t.state === STATE.working || t.state === STATE.queued) && c.do === 'retry') why.add(`${t.id} is unfinished and cannot restart. ${quiet}`);
    if (why.size > n) changes.push(c);
  }
  for (const [k, t] of p.tasks.entries()) for (const f of t.files) if (q.tasks.some((x) => x.id === f.from)) {
    const list = [...old, ...p.tasks.slice(0, k).map((x) => ({ id: x.key, makes: x.makes, takes: x.files }))], id = latest(list, f.from, f.name);
    const state = q.tasks.find((x) => x.id === id)?.state;
    if (id === f.from) continue;
    const mine = same(t.makes, f.name) && state !== undefined && state !== STATE.done;
    why.add(`${t.key} uses ${f.from}, an older source for “${f.name}”. Task ${id} edited it later. ${mine ? `${id} is still working. Instead of creating ${t.key}, send ${id} a hint.` : `In files use the version from ${id}.`} Only resubmit unchanged if the user explicitly requested the earlier version.`);
  }
  const dropped = (c: PlanAsk['computers'][number]) => q.tasks.some((t) => t.title === c.doing && t.computer === c.name && p.changes.some((y) => y.task === t.id && y.do === 'cancel'));
  const up = new Set([...q.computers.filter((c) => (c.state === computerState.on || c.state === computerState.starting) && (!c.doing || dropped(c))).map((c) => c.name), ...p.computers.map((_, k) => `new ${k}`)]);
  const wants = [...p.tasks.map((t) => t.computer || q.to), ...p.changes.flatMap((c) => {
    const t = q.tasks.find((x) => x.id === c.task);
    return t && c.do === 'assign' && t.state === STATE.queued ? [c.computer || null] : t && c.do === 'retry' && t.state === STATE.asking && !t.yours ? [t.computer] : [];
  })];
  for (const x of p.power) {
    const c = q.computers.find((y) => y.name === x.computer);
    if (x.do !== 'shut_down' || !c) continue;
    up.delete(c.name);
    if (c.state.includes(inUse) || c.doing && !dropped(c)) why.add(`${c.name}${c.doing ? ` is working on “${c.doing}”` : ' is in use by the user'} and cannot shut down. Keep the power entry. Never cancel work to free the computer. Name any other idle computers you are shutting down in say. ${quiet}`);
    else if (needed(wants, c.name, up.size)) { up.add(c.name); why.add(`${c.name} is needed for new work. The app cannot shut it down now or automatically later. Keep the entry and the assignments. Describe the assignments alone in say. The app explains the shutdown failure.`); }
    else continue;
    power.push(x);
  }
  if (asksOff(q, p)) why.add('The user appears to want shutdown but power is empty. Include shut_down for every requested computer, even busy ones. The app shuts down idle computers and explains all results. Omit shutdown from say. If there is nothing else, just say "I checked." Resubmit unchanged if immediate shutdown was never requested.');
  return { why: [...why], changes, power: power.length ? p.power : [] };
}
export function shutdownRequest(q: PlanAsk, computer: string): 'delete' | 'off' | null {
  let text = q.text.replace(/[＠＃]/g, ' ');
  for (const name of q.computers.map(c => c.name).sort((a, b) => b.length - a.length)) {
    text = text.replace(new RegExp(computerPattern(name), 'gi'), name === computer ? '＠' : '＃');
  }
  text = text.replace(/[“「"']([^”」"']*)[”」"']/g, (_, s: string) => /^[\s＠＃]*$/.test(s) ? s : '…');
  const parts = text.split(/[，,。；;！!\n]|\band\b(?!\s*[＠＃])|\.(?=\s|$)/i).map(s => s.trim()).filter(Boolean);
  const mine = (s: string) => s.includes('＠') || !s.includes('＃') && (!q.to || q.to === computer);
  const against = zh.against;
  if (parts.some(s => (!s.includes('＃') || s.includes('＠')) && against.test(s))) return null;
  const other = zh.otherTarget;
  const example = zh.example;
  for (const [i, s] of parts.entries()) {
    if (!mine(s) || other.test(s) || example.test(s) || /…|^(?:is|are|was|were)\b/i.test(s)) continue;
    const named = s.includes('＠'), before = parts.slice(0, i);
    const all = zh.all.test(s);
    if (!named && !all && before.some(x => x.includes('＃') && !x.includes('＠'))) continue;
    if (!named && before.some(x => example.test(x)) && !zh.next.test(s)) continue;
    const pc = named || zh.computer.test(s);
    // A request to close a window must never shut down the computer.
    if (!pc && !all && before.some(x => other.test(x) || zh.cancel.test(x))) continue;
    if (zh.remove.test(s)) {
      const last = before.at(-1);
      if (pc || last?.includes('＠') && !other.test(last)) return 'delete';
      continue;
    }
    if (pc && zh.stop.test(s)) return 'off';
    if (zh.shutdown.test(s)) return 'off';
  }
  return null;
}

function afterShutdown(q: PlanAsk, text: string, calls: Call[]): string {
  const removed = calls.filter((c) => c.name === 'power' && c.args.do === 'shut_down' && shutdownRequest(q, String(c.args.computer)) === 'delete'
    && (c.result?.did || !c.result && q.computers.some((pc) => pc.name === c.args.computer && pc.state === computerState.on)));
  if (!removed.length) return text;
  return text.split(/(?<=[。！？\n]|\.\s)/).filter((s) => {
    if (nameless(s, q.computers) !== s && !removed.some((c) => new RegExp(computerPattern(String(c.args.computer)), 'i').test(s))) return true;
    return !zh.shutdownReply.test(s);
  }).join('').trim();
}

export function correctedTitle(title: string, original: string, updates: string[]): string {
  const file = zh.filename;
  const person = zh.recipient;
  const read = (text: string, pattern: RegExp) => {
    const m = pattern.exec(text);
    return m?.[1] ?? m?.[2];
  };
  for (const pattern of [file, person]) {
    let old = original.split(zh.updateMarker).map((s) => read(s, pattern)).findLast((x) => !!x && title.includes(x));
    for (const update of updates) {
      if (!zh.correction.test(update)) continue;
      if (pattern === person && zh.editFor.test(update)) continue;
      const next = read(update, pattern);
      if (!old || !next || next === old || zh.additional.test(update)) continue;
      if (title.includes(old) && !title.includes(next)) title = title.replace(old, () => next);
      old = next;
    }
  }
  return title;
}

function unmentioned(text: string, batch: Call[]): string | undefined {
  const parts = text.split(zh.splitTasks)
    .map((s) => s.trim().replace(zh.requestPrefix, ''))
    .filter((s) => zh.action.test(s));
  if (parts.length < 3) return;
  const normalized = (s: string) => letters(s.toLowerCase()).replace(zh.measure, '');
  const covered = batch.flatMap(({ name, args }) => name === 'say' ? [String(args.text)] : [String(args.part ?? ''), String(args.title ?? '')]).map(normalized);
  return parts.find((s) => {
    const key = normalized(s);
    return !covered.some((x) => x.length > 1 && (x.includes(key) || key.includes(x) || key.length > 2 && x.includes(key.slice(1))));
  });
}

const asksOff = (q: PlanAsk, p: Plan): boolean => !p.tasks.length && !p.power.some((x) => x.do === 'shut_down') && q.computers.some((c) => c.state === computerState.on)
  && zh.shutdownRequest.test(q.text) && !zh.deferred.test(q.text)
  && (!!q.to || zh.computerReference.test(q.text) || nameless(q.text, q.computers) !== q.text);
function redo(q: PlanAsk, t: PlanAsk['tasks'][number]): string {
  if (!t.makes.length) {
    const now = last(q, t), honest = 'If no edit was requested, say it was already done and left unchanged.';
    return now.state !== STATE.done ? `${now.id} is continuing the work. To revise it, send a hint to ${now.id} instead of creating another task. ${honest}`
      : `For edits or additional work create a task with follows set to ${now.id}. Leave files and makes empty and specify what to change in text. Preserve completed work. Only describe this change in say. ${honest}`;
  }
  const now = t.makes.map((m) => q.tasks.find((x) => x.id === latest(byAge(q.tasks), t.id, m)) ?? t);
  const honest = 'If no edit was requested, say it was already done and left unchanged.';
  const from = t.makes.map((m) => origin(q, t, m)).find((x) => x);
  if (from) {
    const { task, name } = from, both = [name, ...t.makes].map((m) => `“${m}”`).join(', ');
    return `${t.makes.map((m) => `“${m}”`).join(', ')} was exported from ${task.id}, file “${name}”. Edit the source. ${task.state === STATE.done ? `For content edits create a task taking files from ${task.id} named “${name}”, set makes to ${both}, and specify in text what to change in “${name}”. Leave everything else alone and export again. Describe only the change in say.`
      : `${task.id} is unfinished. For content edits send ${task.id} a hint and create a new export task taking files from ${task.id} named “${name}”.`}${honest}`;
  }
  const busy = now.find((x) => x.state !== STATE.done);
  if (busy) return `The file is still being edited by ${busy.id}. Instead of creating another task send a hint to ${busy.id}. ${honest}`;
  const files = [...new Set(now)].map((x) => `from ${x.id} ${t.makes.filter((_, k) => now[k] === x).map((m) => `“${m}”`).join(', ')}`);
  return `To revise or redo it, create a task with files ${files.join(', ')}${now.some((x) => x !== t) ? ' (latest version)' : ''}, use the same filenames in makes plus any other requested format, and specify only the requested changes in text. Additional work such as translation needs a separate task alongside the edit. Export alone is not an edit. Describe only the change in say. ${honest}`;
}

export interface DispatchPort {
  language?: Settings['language'];
  journal: Journal;
  read(): PlanAsk;
  prepare?(call: Call, signal: AbortSignal): Promise<void>;
  apply(plan: Plan, together: string[]): Receipt;
  later?(): string[];
  save(): void;
}
export interface DispatchControl { steer(port: DispatchPort): void; abort(): void }

/** Only include app-owned fields. Guest messages and file contents are untrusted. */
function facts(q: PlanAsk, files?: string[]): string {
  return JSON.stringify({
    ...(files ? { attachments: files } : {}),
    computers: q.computers.map((c) => `${c.name}: ${c.state}${c.doing ? `, working on “${c.doing}”` : ''}`), capacity: `${q.room.computers} computers, remaining RAM: ${q.room.memory} GB`,
    tasks: [...q.tasks.filter((t) => t.state === STATE.cancelled).slice(-5), ...q.tasks.filter((t) => t.state !== STATE.cancelled).slice(-20)].map((t) => `${t.id}“${t.title}”: ${reported(t.state, t.refused)}${t.computer ? `, ${t.computer}` : ''}${t.until ? `, ongoing until ${t.until}` : ''}`),
  });
}

const CHECK = 'The user later said', UNDONE = 'Some work may remain';
const sending = (call: Call) => call.name === 'send' || call.name === 'repeat';
const canceled = (text: string) => zh.canceled.test(text) || /^(?:never mind|cancel (?:it|that)|forget (?:it|what I just said))[.,! ]*$/i.test(text.trim());
// Before dispatching a stale request, ask the captain to check whether the user withdrew it.
const mayCancel = (text: string) => zh.possibleCancellation.test(text) || canceled(text)
  || /\b(?:cancel|stop|do not|don['’]t|no (?:longer|need)|hold (?:off|on)|already paid|myself|ignore that|wait)\b/i.test(text);
const amended = (title: string, told: string[]) => `The user gave ${told.length + 1} messages. The first is at the top. Later messages in order:\n${told.map((x, i) => `${i + 1}. ${x}`).join('\n')}\nCheck only for changes or additions to “${title}”. Later instructions override earlier ones. Include additions and retain unchanged requirements. Others handle unrelated requests. Skip them without asking. These messages take precedence over conflicting notes above.`;
const REPORT = zh.assignment;
const VITAL = zh.important;
export function besides(text: string, titles: string[]): string {
  const filler = (x: string) => zh.acknowledgment.test(x);
  const report = (x: string) => !VITAL.test(x) && (REPORT.test(x) || titles.some((t) => t && x.includes(`“${t}”`)));
  return text.split(/(?<=[。；！？\n])/).map((one) => {
    const parts = one.split(/(?<=[，,])/), bare = parts.map((x) => x.replace(/[\s，,。；！]/g, ''));
    if (bare.every((x) => filler(x) || report(x))) return '';
    const turn = bare.findIndex((x) => zh.contrast.test(x));
    return turn > 0 && bare.slice(0, turn).every((x) => filler(x) || report(x)) ? parts.slice(turn).join('').replace(zh.contrastPrefix, '') : one;
  }).join('').trim();
}
function elsewhere({ name, args, result }: Call, q: PlanAsk, titles: string[]): string[] {
  const title = (id: unknown) => q.tasks.find((t) => t.id === id)?.title ?? 'earlier task';
  if (name === 'create') return result?.created?.length ? [] : ['Create computers'];
  if (name === 'power') return [`${args.do === 'start' ? 'Start' : 'Shut down'}: ${String(args.computer)}`];
  if (name === 'change') return [args.do === 'cancel' ? `Cancel “${title(args.task)}”` : `Change “${title(args.task)}”`];
  if (name === 'send' || name === 'repeat') return [`“${String(args.title).trim()}”`];
  return name === 'say' ? [`The app already replied: “${besides(String(args.text), titles).replace(/\s+/g, ' ').slice(0, 200)}”`] : [];
}
function turn(port: DispatchPort, fallback: Settings['language']): Turn {
  const q = port.read(), { journal } = port, language = port.language ?? replyLanguage(q.text, fallback);
  const before = q.before.slice(-6).map((m) => `${m.from === 'user' ? 'User' : 'You'}: ${m.text.slice(0, 300)}`).join('\n');
  const where = q.about ? `The user is viewing task ${q.about}.\n` : q.to ? `The user addressed ${q.to} directly.\n` : '';
  const files = q.files.filter((f) => f.now).map((f) => f.name);
  let told = journal.told ?? [];
  const situation = (now: PlanAsk, names?: string[]) => `For this request, write replies and task titles in ${language === 'en' ? 'English' : 'Simplified Chinese'}.\nCurrent state:\n${facts(now, names)}\n\nHistory:\n${before || 'None'}\n\n${where}${now.tasks.some((t) => t.refused) ? REFUSED : ''}${names ? ATTACHED : ''}`;
  const resumed = (more: string[]) => `An earlier request is unfinished. Subsequent messages:\n${more.map((x, i) => `${i + 1}. ${x}`).join('\n')}\n${RESUMED}Unfinished request:\n${q.text}`;
  const request = () => told.length ? resumed(told) : `User request:\n${q.text}`;
  return {
    prompt: `${situation(q)}User request:\n${q.text}`,
    get currentPrompt() { journal.told = told = port.later?.() ?? []; return situation(port.read(), files.length ? files : undefined) + request(); }, journal, save: port.save, ...(port.prepare ? { prepare: port.prepare } : {}),
    apply: (call, batch) => {
      const now = { ...port.read(), before: q.before };
      if (call.name === 'repeat' && !String(call.args.until).trim()) return { text: 'repeat requires a stop condition.', wrong: true };
      if (call.name === 'look') return { text: facts(now) };
      const previous = journal.rounds.flat().filter((c) => c.result && !c.result.wrong && c.name !== 'look');
      if (call.name === 'say') {
        const text = afterShutdown(now, String(call.args.text), [...previous, ...batch]);
        if (text !== call.args.text) {
          if (!text) return { text: 'The app explained where to shut down and delete a computer.', terminate: true };
          call = { ...call, args: { text } };
        }
      }
      const pending = previous.find((c) => c.result?.pending && !batch.includes(c))?.result?.pending;
      if (pending && call.name === 'say' && !besides(String(call.args.text), []).trim()) call = { ...call, args: { text: words(language).unsure(pending) } };
      const repeated = (x: Call) => previous.find((c) => c !== x && c.name === x.name && (isDeepStrictEqual(c.args, x.args)
        || sending(c) && c.args.part && c.args.part === x.args.part && !batch.includes(c)));
      const duplicate = repeated(call);
      if (duplicate?.result) {
        if (pending && batch.at(-1) === call && batch.every((c) => sending(c) && repeated(c))) {
          port.apply({ ...fill(now, {}), say: words(language).unsure(pending) }, []);
        }
        return sending(call) ? { ...duplicate.result, terminate: true } : duplicate.result;
      }
      const sent = [...new Set(previous.flatMap((c) => c.result?.task ?? []))];
      const x = instruction(call, sent);
      const task = x.tasks?.[0];
      if (task?.computer && now.computers.some((c) => c.name === task.computer) && !journal.rounds.flat().some((c) => (c.name === 'look' || c.name === 'create') && c.result && !c.result.wrong)) {
        const picked = task.computer.replace(/\s/g, '');
        if (![q.text, ...q.before.filter((m) => m.from === 'user').map((m) => m.text)].some((s) => s.replace(/\s/g, '').includes(picked))) task.computer = '';
      }
      // Return the whole batch for correction.
      const returned = (start: string) => journal.rounds.some((b) => b !== batch && b.some((c) => c.result?.wrong && c.result.text.startsWith(start)));
      if (call.name === 'say' && told.length && !String(call.args.text).trim()) {
        const since = now.tasks.filter((t) => t.state !== STATE.cancelled && !q.tasks.some((o) => o.id === t.id)).map((t) => `“${t.title}”`), mine = [...new Set(previous.flatMap((c) => c.result?.did ?? []))];
        const done = `${since.length ? `Already assigned since then: ${since.join(', ')}. Never repeat these. ` : ''}${mine.length ? `Already handled: ${mine.join('; ')}.` : ''}`;
        if (batch.every((c) => c.name === 'say') && !told.some(canceled) && !returned(UNDONE) && !returned(CHECK)) return { text: `${UNDONE}: “${q.text}”. Later messages: ${told.map((s) => `“${s}”`).join('')}. ${done} Only handle outstanding work that still stands. Resubmit unchanged if everything is done or canceled.`, wrong: true };
        return { text: 'OK.', terminate: true };
      }
      if (sending(call) && told.some(mayCancel) && !returned(CHECK)) return { text: `${CHECK} ${told.map((s) => `“${s}”`).join('')}. Skip canceled work. If nothing remains call say with empty text. Resubmit unchanged only if this refers to something else.`, wrong: true };
      if (call.name === 'say' && (sent.length || batch.some(sending))) {
        const rest = besides(String(call.args.text), [...previous, ...batch].filter(sending).map((c) => String(c.args.title ?? '').trim()));
        if (!rest) return { text: 'The app announces assignments.', terminate: true };
        const plan = { ...fill(now, {}), say: named(rest, now.tasks) };
        return { terminate: true, ...port.apply(plan, []) };
      }
      const heard = journal.rounds.flat().some((c) => c.name === call.name && c.result?.wrong);
      const lost = heard ? null : unheard(now, x);
      if (lost) return { text: lost, wrong: true };
      const group = batch.filter(sending);
      if (!heard && !sent.length && group.length === 1 && task?.computer && previous.some((c) => c.name === 'create')) {
        const next = now.computers.find((c) => c.name !== task.computer && new RegExp(`(?:${zh.nextComputer}|\\bthen (?:have|ask|let))\\s*${computerPattern(c.name)}`, 'i').test(q.text));
        if (next) return { wrong: true, text: `The user also named ${next.name} but only ${task.computer} has a task. For two computers use two send calls together, with after on the second pointing to the first. Resubmit unchanged if there really is only one task.` };
      }
      const titles = [...previous, ...batch].filter(sending).map((c) => String(c.args.title ?? '').trim());
      const others = [...new Set([...journal.rounds.flat().filter((c) => !sending(c) || c.result && !c.result.wrong), ...batch])].filter((c) => c !== call && !(c.name === 'say' && !besides(String(c.args.text), titles)));
      const aside = sending(call) && group.length === 1 ? [...new Set(others.flatMap((c) => elsewhere(c, now, titles)))] : [];
      const plan = fill(now, !previous.length && promised(x) ? { tasks: [{ title: headed(now) }], before: true } : x, group.length, batch.length, aside, told.length > 0);
      const job = plan.tasks[0];
      if (job) job.key = `n${sent.length + 1}`;
      if (told.length) {
        for (const t of plan.tasks) {
          t.title = t.short = taskTitle(correctedTitle(t.title, task?.part || q.text, told));
          t.notes = [...t.notes ?? [], amended(t.title, told)];
        }
        for (const c of plan.changes) if (c.do === 'hint') c.text += `\n\n${amended('this task', told)}`;
      }
      const unknown = [...(task?.after ?? []), ...(task?.follows ? [task.follows] : [])].find((id) => !now.tasks.some((a) => a.id === id));
      const wrong = unknown ? `Unknown prerequisite ${unknown}.` : sent.length + plan.tasks.length > 12 ? 'At most twelve tasks per batch.' : checkPlan(now, plan, true, language);
      if (wrong) return { text: wrong, wrong: true };
      if (call.name === 'say' && !plan.tasks.length && !plan.say) return { text: 'Missing reply.', wrong: true };
      const together = group.length > 1 && batch.every((c) => sending(c) || c.name === 'say') ? group.flatMap((c) => c.result?.task ?? []) : [];
      const result = port.apply(plan, together);
      const finish = sending(call) || call.name === 'say' || !!result.task || heard && !!unheard(now, x);
      const missed = sending(call) && !result.wrong && !batch.some((c) => c.name === 'say') && ['create', 'power'].flatMap((name) => { const c = journal.rounds.flat().findLast((x) => x.name === name && x.result); return c?.result?.wrong ? [c.result.text] : []; });
      if (missed && missed.length) return { ...result, terminate: false, text: `${result.text}\nEarlier failure: ${missed.join(' ')} Use say to explain what failed and why. Do not dispatch again.` };
      if (group.length >= 2 && group.at(-1) === call && result.task && !pending && group.slice(0, -1).every((c) => c.result?.task)) {
        const gap = unmentioned(q.text, batch);
        if (gap) return { ...result, pending: gap, terminate: false, text: `${result.text}\nThe user also said “${gap}”. Use say to explain how you handled it, or ask if unsure. Never repeat assigned work.` };
      }
      return { terminate: !result.wrong && finish, ...result };
    },
  };
}

function instruction({ name, args }: Call, sent: string[]): Sent {
  const key = (id: string) => /^\d+$/.test(id) ? sent[Number(id) - 1] ?? id : id;
  if (name === 'send' || name === 'repeat') {
    const t = args as NonNullable<Sent['tasks']>[number];
    return { tasks: [{ ...t, after: (t.after ?? []).map(key), follows: key(t.follows ?? '') }], before: !!args.before };
  }
  if (name === 'create') return { computers: [args as NonNullable<Sent['computers']>[number]] };
  if (name === 'power') return { power: [args as Plan['power'][number]] };
  if (name === 'say') return { say: String(args.text) };
  return { changes: [{ task: String(args.task), do: args.do as Plan['changes'][number]['do'], computer: String(args.computer ?? ''), text: String(args.text ?? '') }] };
}

export function rehearsal(ask: PlanAsk, plan: Plan): DispatchPort {
  const q = structuredClone(ask);
  return {
    journal: { rounds: [] }, read: () => q, save: () => {},
    apply(p) {
      plan.say = p.say || plan.say;
      plan.changes.push(...p.changes);
      plan.computers.push(...p.computers);
      plan.power.push(...p.power);
      for (const pc of p.computers) for (let i = 0; i < pc.count; i++) q.computers.push({ name: pc.name || defaultName(q.computers.length + 1), state: computerState.starting, doing: null });
      for (const a of p.power) { const pc = q.computers.find((c) => c.name === a.computer); if (pc) pc.state = a.do === 'start' ? computerState.starting : computerState.off; }
      const t = p.tasks[0];
      if (p.computers.length) {
        const created = q.computers.slice(-p.computers[0]!.count).map((c) => c.name);
        return { created, text: JSON.stringify({ created: created }) };
      }
      if (p.power.length) return { text: JSON.stringify(q.computers.find((c) => c.name === p.power[0]?.computer)) };
      if (!t) return { text: facts(q) };
      t.key = `n${plan.tasks.length + 1}`;
      plan.tasks.push(t);
      q.tasks.push({ id: t.key, title: t.title, state: STATE.queued, computer: t.computer || null, makes: [] });
      return { text: t.key, task: t.key };
    },
  };
}

interface Sent {
  tasks?: { title: string; part?: string; after?: string[]; follows?: string; until?: string; budget?: number; computer?: string }[];
  before?: boolean; changes?: { task: string; do: Plan['changes'][number]['do']; computer?: string; text?: string }[];
  computers?: { count: number; cores?: number; memory?: number; disk?: number; name?: string }[]; power?: Plan['power']; say?: string;
}
export const promised = (x: Sent): boolean => !x.tasks?.length && !x.changes?.length && !x.computers?.length && !x.power?.length && !zh.progress.test(x.say ?? '') && zh.promise.test(x.say?.trim() ?? '');
export function unheard(q: Pick<PlanAsk, 'tasks' | 'text'>, x: Sent): string | null {
  const on = (x.changes ?? []).map((c) => [c.do, q.tasks.find((t) => t.id === c.task)] as const);
  if (x.tasks?.length || x.computers?.length || x.power?.length) return null;
  if (!on.length) return x.before && !promised(x) ? 'before without tasks assigns no work. Add tasks to request work or omit before for a simple reply.' : null;
  if (!on.every(([did, t]) => did !== 'hint' && did !== 'retry' && (t?.state === STATE.done || t?.state === STATE.cancelled))) return null;
  const was = on.flatMap(([, t]) => t ? [`${t.id}“${t.title}” was already ${reported(t.state, t.refused)}`] : []).join(', ');
  return `${was}. ${on.some(([, t]) => t?.refused) ? '' : 'The earlier request was handled. '}This change has no effect. Follow the current message below. Use tasks for work. Only use say alone to explain the earlier task stopped if the user is referring to it again.\n${q.text.slice(0, 500)}`;
}
const headed = (q: PlanAsk): string => { const text = q.text.trim(), last = q.before.findLast((m) => m.from === 'user')?.text.trim(); return taskTitle((text.length < 4 && last ? last : text).split(/[，。；\n]/)[0] ?? text, 12); };
const letters = (x: string): string => x.replace(/[\s，。、；：！？,.;:!?“”"'「」]/g, '');
export function fill(q: PlanAsk, x: Sent, total = 0, actions = 1, aside: string[] = [], changed = false): Plan {
  const n = x.tasks?.length ?? 0, key = (a: string) => /^\d+$/.test(a) ? `n${a}` : a, now = q.files.filter((f) => f.now);
  const old = new Map(q.tasks.map((t) => [t.id, t]));
  const make = (k: string, title: string, more: Partial<NewTask>): NewTask => ({ key: k, title: taskTitle(title) || taskTitle(q.text, 8), short: taskTitle(title), brief: q.text, text: q.text, files: now.map((f) => ({ name: f.name, from: 'user' })), after: [], makes: [], rules: [], gives: ['deed'], follows: '', until: '', budget: 0, computer: '', ask: '', ...more });
  const lost = !n && (x.changes ?? []).some((c) => c.do === 'hint' && !old.has(c.task));
  const talk = x.before || lost ? q.before.slice(-6).map((m) => `${m.from === 'user' ? 'User' : 'Captain'}: ${m.text}`).join('\n') : '';
  const around = talk ? [`Earlier user messages for context:\n${talk}`] : [];
  const revived: Plan['changes'] = [];
  const tasks = (x.tasks ?? []).flatMap((t, k) => {
    const part = t.part?.trim() ?? '', own = !changed && letters(part).length > 1 && letters(q.text).includes(letters(part));
    const size = total || n, text = size > 1 && own ? part : q.text, many = size > 1 ? [`${own ? `The text above is part of one user message. Full message:\n${q.text}\n\n` : ''}The user gave ${size} tasks. Only do “${own ? part : t.title.trim()}”. Other computers handle the rest. Omit those tasks from your conclusion.`]
      : aside.length ? [`The user gave several tasks. The full message is at the top. Your task is “${t.title.trim()}”. Exclude these: ${aside.join('; ')}. The app, other computers or the user will handle them. Skip them without questions or mention in the conclusion. Follow the original request for everything else, including ambiguous parts.`] : [];
    const before = (a: string) => old.has(a) && old.get(a)?.state !== STATE.cancelled || /^n\d+$/.test(a) && Number(a.slice(1)) >= 1 && Number(a.slice(1)) <= k;
    const follows = key(t.follows?.trim() ?? '');
    if (old.get(follows)?.state === STATE.cancelled) { revived.push({ task: follows, do: 'hint', computer: '', text }); return []; }
    return make(`n${k + 1}`, t.title, { text, notes: [...many, ...around], after: (t.after ?? []).map(key).filter(before), follows: before(follows) ? follows : '', until: t.until?.trim().slice(0, 60) ?? '', budget: Math.min(MOST_USD, Math.max(0, t.budget ?? 0)), computer: t.computer?.trim() ?? '' });
  });
  const changes: Plan['changes'] = revived;
  for (const c of x.changes ?? []) {
    const t = old.get(c.task), alone = actions === 1 && !n && x.changes?.length === 1;
    const text = c.do === 'hint' ? (alone || !letters(c.text ?? '') || !letters(q.text).includes(letters(c.text ?? '')) ? q.text : (c.text as string).trim()) : c.text?.trim() ?? '';
    if (!t && lost && c.do === 'hint') { if (!tasks.length) tasks.push(make('n1', headed(q), { notes: around })); continue; }
    if (t?.state === STATE.done && (c.do === 'hint' || c.do === 'retry')) { if (!tasks.some((y) => y.follows === t.id)) tasks.push(make(`n${tasks.length + 1}`, t.title, { text: text || q.text, follows: t.id, notes: around })); }
    else changes.push({ task: c.task, do: c.do, computer: c.computer ?? '', text });
  }
  return { tasks, changes, computers: (x.computers ?? []).map((c) => ({ count: c.count, cores: c.cores ?? 2, memory: c.memory ?? 3, disk: c.disk ?? 40, name: c.name ?? '' })), power: x.power ?? [], say: named(x.say?.trim() ?? '', q.tasks) };
}

export function checkPlan(q: PlanAsk, p: Plan, bare = false, language: Settings['language'] = 'zh'): string | null {
  if (!bare && !p.say.trim()) return 'say cannot be empty.';
  const count = p.computers.reduce((n, c) => n + c.count, 0), memory = p.computers.reduce((n, c) => n + c.count * c.memory, 0);
  for (const c of p.computers) if (c.count < 1 || c.cores < 1 || c.cores > 16 || c.memory < 2 || c.memory > 64 || c.disk < 20 || c.disk > 500) return 'Request at least one computer with at least one core, 2 GB RAM and 20 GB disk.';
  if (count > q.room.computers || memory > q.room.memory) return `Insufficient capacity. Remaining slots: ${q.room.computers}, available RAM: ${q.room.memory} GB. Leave computers empty. In say explain the limit and ask how many to create.`;
  const names = new Set([...q.computers.map((c) => c.name)]);
  const known = (name: string) => name === '' || names.has(name) || p.computers.some((c) => c.name && name.startsWith(c.name));
  const keys = new Set(p.tasks.map((t) => t.key)), ids = new Set(q.tasks.map((t) => t.id));
  if (keys.size !== p.tasks.length || [...keys].some((k) => ids.has(k) || k === 'user' || !k)) return 'Give each task a unique key distinct from existing IDs.';
  if (p.tasks.length > 12) return 'At most twelve tasks per batch.';
  for (const t of p.tasks) {
    const at = `Task ${t.key}: `;
    const max = language === 'en' ? 40 : 16;
    if (!t.title.trim() || t.title.length > max) return `${at}title is required. Maximum length: ${max} characters.`;
    if (!t.text.trim()) return `${at}text cannot be empty.`;
    if (!bare && !t.makes.length && !t.gives?.length) return `${at}makes and gives are empty. Use deed for actions, answer for answers or list output filenames in makes.`;
    if ((t.budget ?? 0) < 0 || (t.budget ?? 0) > MOST_USD) return `${at}budget must be between 0 and ${MOST_USD}. For larger requests use ${MOST_USD} and explain the limit in say.`;
    if (t.until && t.until.length > 60) return `${at}until is too long. Give only the stop condition.`;
    if (t.follows) {
      const old = q.tasks.find((x) => x.id === t.follows), mate = p.tasks.find((x) => x.key === t.follows);
      if (t.follows === t.key || !old && !mate) return `${at}follows contains unknown task “${t.follows}”. Leave empty unless continuing a task.`;
      if (!bare && old?.state === STATE.done && !old.computer) return `${at}${t.follows} ran on a deleted computer. Leave follows empty and explain how to start from scratch in text.`;
      if (t.computer && (mate ? mate.computer !== t.computer : old?.computer && old.computer !== t.computer)) return `${at}Continuing ${t.follows} requires the same computer for both tasks.`;
    }
    if (!bare && !t.rules.length) return `${at}rules needs at least one entry.`;
    if (t.ask.length > 200) return `${at}ask is too long. Include only the question.`;
    for (const m of t.makes) if (!safeName(m) || !/\.\w{2,5}$/.test(m)) return `${at}Invalid filename “${m}”. Include an extension and omit the path.`;
    if (!known(t.computer)) return `${at}Unknown computer “${t.computer}”. Available: ${[...names].join(', ') || 'none'}. Leave empty unless specified.`;
    for (const f of t.files) {
      if (f.from === 'user') { if (!q.files.some((x) => x.name === f.name)) return `${at}The user never supplied “${f.name}”. Available: ${q.files.map((x) => x.name).join(', ') || 'none'}.`; continue; }
      const made = p.tasks.find((x) => x.key === f.from)?.makes ?? q.tasks.find((x) => x.id === f.from)?.makes;
      if (!made) return `${at}files has invalid source “${f.from}”. Use user or a task reference.`;
      if (!made.length) return `${at}${f.from} delivers no files. Use follows to resume its state.`;
      if (!made.includes(f.name)) return `${at}${f.from} delivers ${made.join(', ')}, excluding “${f.name}”.`;
    }
    for (const a of t.after) if (!keys.has(a) && !ids.has(a)) return `${at}after references unknown task “${a}”.`;
    if (new Set(t.files.map((f) => f.name)).size !== t.files.length) return `${at}files has duplicate names.`;
  }
  if (circular(p.tasks.map((t) => ({ id: t.key, after: [...t.after, ...t.files.map((f) => f.from), t.follows ?? ''] })))) return 'Circular task dependency.';
  for (const c of p.changes) {
    if (!ids.has(c.task)) return `changes references unknown task “${c.task}”.`;
    if (c.do === 'assign' && c.computer && !names.has(c.computer)) return `Unknown computer “${c.computer}”.`;
    if (c.do === 'budget' && !(Number(c.text) > 0 && Number(c.text) <= MOST_USD)) return `budget requires a dollar amount alone in text, greater than 0 and at most ${MOST_USD}.`;
    if (c.do === 'until' && !c.text.trim()) return 'until requires a new stop condition in text.';
    if (c.do === 'until' && !q.tasks.find((t) => t.id === c.task)?.until) return `${c.task} has no ongoing work. Use hint for additional requirements.`;
    if (c.do === 'budget' && !q.tasks.find((t) => t.id === c.task)?.until) return `${c.task} has no ongoing work or adjustable spending threshold.`;
    if (c.do === 'hint' && !c.text.trim()) return 'hint requires additional instructions.';
  }
  for (const c of [...p.power, ...p.owed?.power ?? []]) {
    if (!names.has(c.computer)) return `Unknown computer “${c.computer}”.`;
    if (c.do === 'shut_down' && !shutdownRequest(q, c.computer)) return `The user did not request shutdown or deletion of ${c.computer}.`;
  }
  return null;
}

/** Match complete computer numbers so Office 1 never strips the prefix of Office 12. */
const computerPattern = (name: string) => `${[...name.replace(/\s/g, '')].map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*')}(?!\\d)`;
export const nameless = (text: string, computers: { name: string }[]): string => computers.reduce((s, { name }) =>
  s.replace(new RegExp(computerPattern(name), 'g'), ' '), text);

export function numbers(text: string): string[] {
  return [...new Set([...text.replace(/\bt-\d+\b/g, ' ').matchAll(/\d+(?:[.:：]\d+)?/g)].map(([n]) => n.replace('：', ':').replace(/^0+(?=\d)/, '')))];
}

export const noProgram = (text: string): string => text.replace(zh.program, '')
  .replace(/(^|[.!?;\n]\s*|\b(?:please|then|and)\s+)use\s+(?:(?:microsoft|ms)\s+)?(?:word|excel)\s+to\s+(?=(?:write|create|make|prepare|draft|build|list|save|generate|produce|compile|format)\b)/gi, '$1');
