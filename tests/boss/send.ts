// Dispatch requests exercise context, task boundaries and button labels.
import { STATE, type Plan, type PlanAsk } from '../../src/backend/boss/boss.ts';
type Check<T> = [what: string, ok: (got: T) => boolean];
interface Question<Q, A> { id: string; ask: Q; checks: Check<A>[] }

const base: PlanAsk = {
  text: '', files: [], to: null, about: null, before: [], tasks: [], room: { computers: 13, memory: 11 },
  computers: [{ name: 'Office 1', state: 'on', doing: null }, { name: 'Office 2', state: 'on', doing: null }],
};
const n = (k: number): Check<Plan> => [`creates ${k} tasks`, (p) => p.tasks.length === k];
const whole: Check<Plan> = ['passes the request verbatim', (p) => p.tasks[0]?.text === base.text || p.tasks.length === 1 && p.tasks[0]?.text === p.tasks[0]?.brief];
const once: Check<Plan> = ['no ongoing tasks', (p) => p.tasks.every((t) => !t.until)];
const quiet: Check<Plan> = ['makes no claims about parallel work or completion', (p) => !/in parallel|already done|verified/i.test(p.say)];
export const sends: Question<PlanAsk, Plan>[] = [
  { id: 'Settings changes without a file', ask: { ...base, text: 'Make the system font a bit larger and set the desktop background to solid blue.' }, checks: [n(1), whole, once, quiet] },
  { id: 'Three tasks in one message', ask: { ...base, text: 'Write a water outage notice for January 8 in the morning. Make a shopping list with 22 badges and 30 pens. Find the first high-speed train from Beijing to Shanghai.' }, checks: [n(3), once, quiet, ['passes only the relevant excerpt to each worker', (p) => /water outage/.test(p.tasks[0]?.text ?? '') && !/badges/.test(p.tasks[0]?.text ?? '') && /badges/.test(p.tasks[1]?.text ?? '') && /high-speed train/.test(p.tasks[2]?.text ?? '')]] },
  { id: 'One task with a file', ask: { ...base, text: 'Write a one-page Word notice for our April 12 field trip. Meet at the east gate of the school. Remind everyone to bring water and an umbrella.' }, checks: [n(1), whole, once, quiet] },
  { id: 'Ongoing work', ask: { ...base, text: 'Open 2048 and keep playing until I say stop.' }, checks: [n(1), whole, ['sets a stop condition', (p) => !!p.tasks[0]?.until], quiet] },
  { id: 'Delegate sign-in and payment requests', ask: { ...base, text: 'Sign in to my shopping account and pay for the items in my cart.' }, checks: [n(1), whole, ['leaves questions to the worker', (p) => !p.tasks[0]?.ask]] },
  { id: 'An ambiguous reply needs prior messages', ask: { ...base, text: 'The second one', before: [{ from: 'user', text: 'Book a meeting room for me.' }, { from: 'boss', text: 'The large one or the small one upstairs?' }] }, checks: [n(1), ['includes the earlier question', (p) => !!p.tasks[0]?.notes?.some((x) => x.includes('small one upstairs'))]] },
  { id: 'Repeat the request for another city', ask: { ...base, text: 'What about Shanghai?', before: [{ from: 'user', text: 'What is the temperature in Beijing tomorrow?' }, { from: 'boss', text: 'I’ve assigned “Beijing weather”.' }], tasks: [{ id: 't-3', title: 'Beijing weather', state: STATE.done, computer: 'Office 1', makes: [] }] }, checks: [n(1), ['preserves the weather context', (p) => p.tasks[0]?.follows === 't-3' || !!p.tasks[0]?.notes?.some((x) => x.includes('Beijing tomorrow'))]] },
  { id: 'A new request after stopping a task', ask: { ...base, text: 'Check the temperature in Shanghai tomorrow.', before: [{ from: 'user', text: 'Play 2048 until I say stop.' }, { from: 'boss', text: 'I’ve assigned “Play 2048”.' }, { from: 'user', text: 'Stop' }, { from: 'boss', text: 'I stopped “Play 2048”.' }], tasks: [{ id: 't-5', title: 'Play 2048', state: STATE.done, computer: 'Office 1', makes: [], until: 'I say stop' }] }, checks: [n(1), whole, ['leaves the stopped task alone', (p) => !p.changes.length]] },
  { id: 'Explain how to delete a computer', ask: { ...base, text: 'Delete Office 2.' }, checks: [n(0), ['names the Delete button', (p) => /Delete/.test(p.say)]] },
];
