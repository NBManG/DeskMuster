// Verify guest results against page content and frames, including incorrect model verdicts.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { afterEach, expect, test } from 'vitest';
import { Rig } from '../fake/start.ts';
import { submissions } from '../fake/submissions.ts';
import { STATE, computerState } from '../../src/backend/boss/states-zh.ts';
import { createServer } from 'node:http';
import { Boss, remade, checkPlan, homemade, judge, type Left, type NewTask, type Plan, type PlanAsk, type ReviewAsk, type Verdict } from '../../src/backend/boss/boss.ts';
import { createHands } from '../../src/backend/hands/client.ts';
import { compare } from '../../src/backend/real/sights.ts';
import { alike, thumb } from '../../src/backend/real/preview.ts';

let rig: Rig;
afterEach(async () => { await rig?.end(); });
const texts = () => rig.b.state.talk.map((m) => m.text);
const starts = () => rig.w.log.filter((l) => l.startsWith('start '));
const sent = () => rig.w.log.filter((l) => l.startsWith('submit ')).map((l) => l.replace(/^submit \S+ /, ''));
const lines = (name: string) => rig.w.page?.text.split('\n').filter((l) => l.includes(name)).length;
const image = (at = 0, size = 40, width = 640): Buffer => { const p = new PNG({ width, height: 360 }); p.data.fill(255); for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) p.data.fill(0, ((y + 100) * width + at + x) * 4, ((y + 100) * width + at + x) * 4 + 3); return PNG.sync.write(p); };
const orders: { id: string; text: string; previous: unknown }[] = [];
async function make(count = 1): Promise<void> {
  rig = await Rig.make(count);
  orders.length = 0;
  const { start } = rig.hands;
  rig.hands.start = (a, job) => { orders.push(job); return start(a, job); };
}

test('Keep the final frame and computer for work without files', async () => {
  await make();
  rig.w.shots.now = image(10, 60, 2560);
  await rig.tell('Handle: Parking form, Unclear result');
  await rig.until(rig.is('Parking form', 'done'));
  const t = rig.task('Parking form');
  expect(t).toMatchObject({ leaves: ['deed'], files: [], result: { where: 'Office 1', look: 'flat' } });
  expect(t?.computer).toBe(rig.b.state.computers[0]?.id);
  expect(t?.result?.answer).toBeUndefined();
  const { preview, screen } = t?.result ?? {};
  expect(preview).toBe(screen);
  expect(PNG.sync.read(readFileSync(join(rig.b.media, preview ?? ''))).width).toBe(2560);
  const { text } = orders[0] as { text: string };
  expect(text).toContain('No file or separate report is required');
  expect(text).toContain('leave the page or window showing the final result open');
  expect(text).not.toContain('Save outputs in the work folder');
  expect(texts().join()).not.toMatch(/without producing any files/);
});

test('Retry missing registrations only', async () => {
  await make();
  await rig.tell('Handle: Log two cars');
  await rig.until(rig.is('Log two cars', 'done'));
  expect(orders).toHaveLength(2);
  expect(orders[1]?.text).toContain('Check the current page or settings first');
  expect(orders[1]?.text).toContain('Earlier submission clicks may or may not have succeeded. Do not repeat them: “Submit registration” (CA11111)');
  expect([lines('CA11111'), lines('CA22222')]).toEqual([1, 1]);
  expect(texts()).toContain('I checked “Log two cars” and sent it back. Only one of two cars was registered.');
});

test('Request one read-only inspection before revision', async () => {
  await make();
  await rig.tell('Handle: Apply, Unclear result');
  await rig.until(rig.is('Apply', 'done'));
  expect(orders[1]?.previous).toMatchObject({ files: [], reason: expect.stringMatching(/Show the reference[\s\S]*Never resubmit/) as string });
  expect(orders[1]?.text).toContain('Only show the result this time. Submit nothing');
  expect(orders[1]?.text).not.toContain('Proceed only');
  expect(rig.task('Apply')?.steps.some((s) => s.state === 'sent-back' && s.note === 'Asked the AI to open the result for another check')).toBe(true);
});

test('Offer acceptance when a second inspection is inconclusive', async () => {
  await make();
  await rig.tell('Handle: No evidence, Unclear result');
  await rig.until(rig.is('No evidence', 'asking'));
  const t = rig.task('No evidence');
  expect(orders).toHaveLength(2);
  expect(t?.question?.text).toBe('I couldn’t verify everything for “No evidence, Unclear result”. I couldn’t confirm Complete the request. You can check on “Home” on Office 1. Accept it as is?');
  expect(t?.question?.options[0]).toBe('Accept as is');
  await rig.b.call('answer', { task: t?.id ?? '', text: 'Accept as is' });
  await rig.until(rig.is('No evidence', 'done'));
  expect(rig.task('No evidence')?.result).toMatchObject({ accepted: true, summary: 'You accepted this without a check', where: 'Office 1' });
});

test('Restore pending acceptance and computer details after quit', async () => {
  await make();
  await rig.tell('Check: No evidence, Unclear result');
  await rig.until(rig.is('No evidence', 'asking'));
  await rig.b.close('quit');
  rig.open();
  await rig.until(() => rig.is('No evidence', 'asking')() && rig.b.state.computers.length === 1);
  await rig.b.call('answer', { task: rig.task('No evidence')?.id ?? '', text: 'Accept as is' });
  await rig.until(rig.is('No evidence', 'done'));
  expect(rig.task('No evidence')?.result).toMatchObject({ accepted: true, answer: 'Application submitted.', where: 'Office 1' });
});

test('Keep the original answer when the captain changes numbers', async () => {
  await make();
  await rig.tell('Check: Price check');
  await rig.until(rig.is('Price check', 'done'));
  expect(rig.task('Price check')?.result).toMatchObject({ summary: 'Meadow Cafe is cheapest at $68 per person', answer: expect.stringMatching(/^Meadow Cafe is cheapest at \$68 per person\. Riverside costs \$92 per person\.\n\nChecked “My registrations” \(park\.example\) on \d+\/\d+\/\d+\.$/) as string });
  await rig.tell('Check: Wrong price, Price check');
  await rig.until(rig.is('Wrong price', 'done'));
  expect(rig.task('Wrong price')?.result?.answer).toContain('I opened the page. Meadow Cafe is cheapest at $68 per person. Riverside costs $92 per person.');
});

test('Deduplicate review frames and distinguish conclusions from evidence', async () => {
  await make();
  rig.w.shots = { 't-2-1-CA11111': image(10), now: image(300) };
  await rig.tell('Handle: Log two cars');
  await rig.until(rig.is('Log two cars', 'done'));
  const asked = rig.w.asked.filter((a) => a.tools[0]?.function.name === 'verdict').map((a) => a.messages[1]?.content as { type: string; text?: string; image_url?: { url: string } }[]);
  const [one = []] = asked, said = one.map((p) => p.text ?? '').join('\n');
  expect(said).toContain('CA11111 registered');
  expect(said).toContain('name="worker conclusion, not evidence">\nBoth cars are registered.');
  expect(said).not.toContain('Submitted files:');
  expect(one.at(-1)?.image_url?.url).toBe(`data:image/png;base64,${image(300).toString('base64')}`);
});

test('Review legacy images without page text', async () => {
  await make();
  rig.hands.page = () => Promise.resolve(null);
  await rig.tell('Handle: Open a page');
  await rig.until(rig.is('Open a page', 'done'));
  const { messages } = rig.w.asked.findLast((a) => a.tools[0]?.function.name === 'verdict') as { messages: { content: unknown }[] };
  expect(JSON.stringify(messages[1]?.content)).toContain('No current page text. Use screenshots only');
});

test('Retry page reads only on connection failure', async () => {
  let give: [number, unknown] = [404, { error: 'not_found' }];
  const server = createServer((q, a) => { expect(q.url).toBe('/v1/page'); a.writeHead(give[0]).end(JSON.stringify(give[1])); });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const agent = { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, token: 'x' }, hands = createHands();
  expect(await hands.page(agent)).toBeNull();
  give = [200, { state: 'none', page: null, others: [] }];
  expect(await hands.page(agent)).toBeNull();
  give = [200, { state: 'silent', page: { url: 'u', title: 't', text: null, fields: [], cut: false }, others: [] }];
  expect(await hands.page(agent)).toBeNull();
  const page = { url: 'u', title: 't', text: 'registered', cut: false, fields: [{ name: 'Monthly fee', type: 'checkbox', checked: true }] };
  give = [200, { state: 'ok', page, others: [] }];
  expect(await hands.page(agent)).toEqual(page);
  server.closeAllConnections(); await new Promise((ok) => server.close(ok));
  await expect(hands.page(agent)).rejects.toMatchObject({ why: 'offline' });
});

test('Keep files and a separate final frame for mixed work', async () => {
  await make();
  await rig.tell('Save proof: Save receipt');
  await rig.until(rig.is('Save receipt', 'done'));
  const t = rig.task('Save receipt');
  expect(t?.leaves).toEqual(['file', 'deed']);
  expect(t?.files.map((f) => f.name)).toEqual(['Receipt.docx']);
  expect(t?.result?.screen && existsSync(join(rig.b.media, t.result.screen))).toBe(true);
  expect(t?.result?.preview).not.toBe(t?.result?.screen);
  const said = JSON.stringify(rig.w.asked.findLast((a) => a.tools[0]?.function.name === 'verdict')?.messages[1]?.content);
  expect(said).toContain('Receipt.docx contents');
  expect(said).toContain('CA44444 registered');
});

test('Continue completed work on the same desktop', async () => {
  await make(2);
  await rig.tell('Handle: Parking form, Already registered');
  await rig.until(rig.is('Parking form', 'done'));
  const where = rig.task('Parking form')?.computer, tidied: string[] = [], { tidy } = rig.hands;
  rig.hands.tidy = (a) => { tidied.push(a.token); return tidy(a); };
  await rig.tell('Continue Parking form: Add a car');
  await rig.until(rig.is('Add a car', 'done'));
  expect(rig.task('Add a car')?.computer).toBe(where);
  expect(tidied).toEqual([]);
  expect(orders.at(-1)?.text).toContain('Continue “Parking form, Already registered” on this computer');
  expect(orders.at(-1)?.text).not.toContain('An earlier attempt');
});

test('Prioritize follow-ups on the same computer after dependencies finish', async () => {
  await make();
  await rig.tell('First handle Register A, then continue with Register B');
  await rig.until(() => rig.b.state.tasks.length === 3 && rig.b.state.tasks.every((t) => t.state === 'done'));
  const id = (name: string) => rig.task(name)?.id ?? '';
  expect(starts().map((l) => l.split(' ')[1]?.replace(/-\d+$/, ''))).toEqual([id('Register A'), id('Register B'), id('Other work')]);
});

test('Confirm continuation after cancellation and release placement constraints', async () => {
  await make();
  rig.w.speed = 0;
  await rig.tell('First handle Register A, then continue with Register B');
  await rig.until(rig.is('Register A', 'working'));
  await rig.b.call('cancel', { task: rig.task('Register A')?.id ?? '' });
  expect(rig.task('Register B')?.question?.text).toBe('This task was meant to follow “Register A”, which was canceled. What should I do?');
  expect(texts()).toContain('I’ve canceled “Register A”. Actions already taken haven’t been undone.');
  rig.w.speed = 15;
  await rig.b.call('answer', { task: rig.task('Register B')?.id ?? '', text: 'Do it anyway' });
  await rig.until(rig.is('Register B', 'done'));
  expect(orders.at(-1)?.text).toContain('The previous task was canceled');
});

test('Inspect progress before repeating interrupted registrations', async () => {
  await make();
  rig.w.speed = 30;
  await rig.tell('Handle: Interrupted');
  await rig.until(() => (rig.task('Interrupted')?.steps.findIndex((s) => s.state === 'doing') ?? 0) > 1);
  rig.w.breakMachine(rig.b.state.computers[0]?.id ?? '', 'failed');
  await rig.until(rig.is('Interrupted', 'queued'));
  expect(texts().at(-1)).toBe('Office 1 had a problem. I’ll check progress before retrying “Interrupted”.');
  rig.w.speed = 1;
  await rig.b.call('start', { computer: rig.b.state.computers[0]?.id ?? '' });
  await rig.until(rig.is('Interrupted', 'done'));
  expect(orders.at(-1)?.text).toContain('Never repeat completed actions');
  expect(lines('CA11111')).toBe(1);
  expect(sent()).toEqual([]);
});

test('Read, edit and accept older records', async () => {
  await make();
  await rig.tell('Prepare Old task');
  await rig.until(rig.is('Old task', 'done'));
  await rig.b.close('quit');
  const { Store } = await import('../../src/backend/real/store.ts');
  const store = new Store(join(rig.dir, 'data')), all = store.read();
  for (const [k, v] of all) if (k.startsWith('job/')) { const j = v as Record<string, unknown> & { task: Record<string, unknown> & { result: Record<string, unknown> } }; for (const x of ['follows', 'where', 'said', 'sent', 'showed']) delete j[x]; delete j.task.leaves; delete j.task.result.where; }
  store.save(all); store.close();
  rig.open();
  await rig.until(() => rig.is('Old task', 'done')() && rig.b.state.computers.length === 1);
  await rig.tell('Edit Old task: Use another title');
  await rig.until(rig.is('Edit Old task', 'done'));
  expect(rig.task('Edit Old task')?.files.map((f) => f.name)).toEqual(['Old task.docx']);
});

const q: PlanAsk = { text: '', files: [], to: null, about: null, before: [], computers: [{ name: 'Office 1', state: computerState.on, doing: null }, { name: 'Office 2', state: computerState.on, doing: null }], room: { computers: 1, memory: 8 },
  tasks: [{ id: 't-3', title: 'Register for parking', state: STATE.done, computer: 'Office 2', makes: [] }, { id: 't-4', title: 'Write a notice', state: STATE.done, computer: 'Office 1', makes: ['Notice.docx'] }] };
const one = (more: Partial<NewTask>): Plan => ({ computers: [], changes: [], power: [], say: 'OK.', tasks: [{ key: 'a', title: 'Add another car', short: '', brief: '', text: 'Add a car', files: [], after: [], makes: [], gives: ['deed'], follows: '', until: '', budget: 0, rules: ['Added another car'], computer: '', ask: '', ...more }] });
test('Distinguish revisions from unrelated tasks without files', () => {
  expect(remade(q, one({ follows: 't-3' }), 't-3')).toBe(true);
  expect(remade(q, one({}), 't-3')).toBe(false);
  expect(remade(q, one({ follows: 't-3' }), 't-4')).toBe(false);
});
test('Explain how to link a revision to completed work', async () => {
  const said: string[] = [], plans = [{ ...one({}), tasks: [], changes: [{ task: 't-3', do: 'hint', computer: '', text: 'Add a car' }] }, one({ follows: 't-3' })];
  const server = createServer((r, a) => { let t = ''; r.on('data', (x: Buffer) => { t += x.toString(); }); r.on('end', () => { const m = (JSON.parse(t) as { messages: { role: string; content: string }[] }).messages; if (m.at(-1)?.role === 'tool') said.push(m.at(-1)?.content ?? ''); a.end(JSON.stringify({ choices: [{ message: { tool_calls: [{ id: 'c', function: { name: 'arrange', arguments: JSON.stringify(plans.shift()) } }] } }] })); }); });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const plan = await new Boss({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, token: '', model: '' }, 'en').plan({ ...q, text: 'Add a car', about: 't-3' });
  server.closeAllConnections(); server.close();
  expect(plan.tasks[0]?.follows).toBe('t-3');
  expect(said).toHaveLength(1);
  expect(said[0]).toContain('follows set to t-3');
  expect(said[0]).not.toMatch(/files ,|same filenames in makes/);
});

test('Validate follow-ups and require a file or action', () => {
  expect(checkPlan(q, one({}))).toBeNull();
  expect(checkPlan(q, one({ gives: [] }))).toMatch(/makes and gives are empty/);
  expect(checkPlan(q, one({ gives: [], makes: ['List.docx'] }))).toBeNull();
  expect(checkPlan(q, one({ follows: 't-3' }))).toBeNull();
  expect(checkPlan(q, one({ follows: 't-3', computer: 'Office 2' }))).toBeNull();
  expect(checkPlan(q, one({ follows: 't-3', computer: 'Office 1' }))).toMatch(/same computer/);
  expect(checkPlan(q, one({ follows: 't-9' }))).toMatch(/unknown task/);
  expect(checkPlan(q, one({ follows: 'a' }))).toMatch(/unknown task/);
  expect(checkPlan({ ...q, tasks: [{ ...q.tasks[0] as PlanAsk['tasks'][number], computer: null }] }, one({ follows: 't-3' }))).toMatch(/deleted computer/);
  expect(checkPlan(q, one({ files: [{ name: 'Register.docx', from: 't-3' }] }))).toBe('Task a: t-3 delivers no files. Use follows to resume its state.');
  const [a, b] = [one({ follows: 'b' }).tasks[0] as NewTask, { ...one({ follows: 'a' }).tasks[0] as NewTask, key: 'b' }];
  expect(checkPlan(q, { ...one({}), tasks: [a, b] })).toBe('Circular task dependency.');
});

test('Warn about resubmission during read-only inspection', async () => {
  await make();
  await rig.tell('Handle: Submit again, Unclear result');
  await rig.until(rig.is('Submit again', 'asking'));
  const t = rig.task('Submit again');
  expect(t?.question?.text).toContain('may have been submitted twice');
  await rig.b.call('answer', { task: t?.id ?? '', text: 'Accept as is' });
  await rig.until(rig.is('Submit again', 'done'));
  expect(rig.task('Submit again')?.result).toMatchObject({ accepted: true, summary: 'Accepted despite a possible duplicate' });
});
test('Warn when a partial retry repeats all submissions', async () => {
  await make();
  await rig.tell('Handle: Log two cars and resubmit both');
  await rig.until(rig.is('Log two cars', 'asking'));
  expect(rig.task('Log two cars')?.question?.text).toContain('submitted 2 times instead of 1');
});
test('Keep frames before and after transient success notices', async () => {
  await make();
  await rig.tell('Handle: Flash notice');
  await rig.until(() => rig.w.asked.some((a) => a.tools[0]?.function.name === 'verdict'));
  const said = JSON.stringify(rig.w.asked.find((a) => a.tools[0]?.function.name === 'verdict')?.messages[1]?.content);
  expect(said).toMatch(/immediately after submission 1(?:(?!Previous page)[^])*Registered, reference K9/);
  expect(said).toContain('Plate: CA55555');
});
test('Verify quotes against page text before accepting a verdict', async () => {
  await make();
  await rig.tell('Handle: Open a page, Always pass');
  await rig.until(rig.is('Open a page', 'asking'));
  expect(orders).toHaveLength(2);
  expect(texts().join()).not.toMatch(/done|checked|finished/);
});

test('Pass verified answers to dependent work and review', async () => {
  await make();
  await rig.tell('First check Price check, then handle Apply there');
  await rig.until(rig.is('Apply there', 'done'));
  expect(orders.at(-1)?.text).toContain('Use the answer from “Price check” exactly as given, including all numbers and names (verified):\nMeadow Cafe is cheapest at $68 per person.');
  expect(JSON.stringify(rig.w.asked.findLast((a) => a.tools[0]?.function.name === 'verdict')?.messages[1]?.content)).toContain('Answer from “Price check”');
});
test('Wait for acceptance of unverified answers and flag them downstream', async () => {
  await make();
  await rig.tell('First check No evidence, Unclear result, then handle Apply there');
  await rig.until(rig.is('No evidence', 'asking'));
  expect(rig.task('Apply there')?.state).toBe('queued');
  await rig.b.call('answer', { task: rig.task('No evidence')?.id ?? '', text: 'Accept as is' });
  await rig.until(rig.is('Apply there', 'done'));
  expect(orders.at(-1)?.text).toContain('accepted by the user without review');
  await rig.tell('First check No evidence B, Unclear result, then handle Follow the result');
  await rig.until(rig.is('No evidence B', 'asking'));
  await rig.b.call('answer', { task: rig.task('No evidence B')?.id ?? '', text: 'Cancel task' });
  await rig.until(rig.is('Follow the result', 'asking'));
  expect(rig.task('Follow the result')?.question?.text).toContain('which was canceled');
});

const page = (text: string, more: object = {}) => ({ url: 'http://park.example/mine', title: 'My registrations', text, cut: false, fields: [], ...more });
const left = (more: Partial<Left> = {}): Left => ({ gives: ['deed'], said: 'All registrations succeeded.', steps: [], page: page('CA11111 registered'), before: [], sends: [{ trip: 1, what: 'Submit' }], files: null, shots: [], ...more });
const ask = (l: Left, more: Partial<ReviewAsk> = {}): ReviewAsk => ({ text: 'Register CA11111 at http://park.example', rules: ['CA11111 registered'], given: [], made: [], before: [], left: l, ...more });
const right = (more: object = {}): Verdict => ({ working: '', checks: [{ rule: 'registered', n: 1, found: 'Confirmed', is: 'right', main: true, quotes: ['CA11111 registered'], shot: 0, ...more }], result: 'pass', wrong: '', say: '', options: [], summary: 'registered', unsure: '' });
const result = (l: Left, v = right(), more: Partial<ReviewAsk> = {}) => judge(ask(l, more), l, v, 'en').result;
test('Require evidence for approval', () => {
  expect(result(left())).toBe('pass');
  expect(result(left(), right({ quotes: ['CA11111  registered!'] }))).toBe('pass');
  expect(result(left({ page: null, before: [{ page: page('CA11111 registered'), sent: 1, after: true }] }))).toBe('pass');
  expect(result(left({ shots: [{ url: 'x', note: '' }] }), right({ quotes: [], shot: 1 }))).toBe('pass');
  expect(result(left({ page: page('Settings', { fields: [{ name: 'Language', value: 'Chinese' }] }) }), right({ quotes: ['Language: Chinese'] }))).toBe('pass');
});
test.each(submissions.en)('Require more than form fields for an uncertain English submission (case %#)', suffix => {
  const uncertain = left({
    sends: [{ trip: 1, what: '“Submit” (http://park.example/mine)' + suffix }],
    page: page('Register', { fields: [{ name: 'Plate', value: 'CA11111' }] }),
  });
  expect(result(uncertain, right({ quotes: ['Plate: CA11111'] }))).toBe('show');
});

test.each<[string, Left, Verdict, Partial<ReviewAsk>?]>([
  ['quote absent from the page', left({ page: page('Welcome') }), right()],
  ['one character differs', left({ page: page('CA11112 registered') }), right()],
  ['no direct quotes', left(), right({ quotes: [] })],
  ['only in the conclusion', left({ page: page('Welcome'), said: 'CA11111 registered' }), right()],
  ['one quote missing', left(), right({ quotes: ['CA11111 registered', 'CA22222 registered'] })],
  ['screenshot absent', left({ shots: [{ url: 'x', note: '' }] }), right({ quotes: [], shot: 2 })],
  ['only in an input field, never submitted', left({ sends: [], page: page('Register', { fields: [{ name: 'Plate', value: 'CA11111' }] }) }), right({ quotes: ['Plate: CA11111'] })],
  ['only in an input field, legacy warning from an earlier guest', left({ sends: [{ trip: 1, what: '“Submit” (http://park.example/mine), page showed a dialog, may already have been submitted' }], page: page('Register', { fields: [{ name: 'Plate', value: 'CA11111' }] }) }), right({ quotes: ['Plate: CA11111'] })],
  ['only visible before submission', left({ page: page('Submitting'), before: [{ page: page('CA11111 registered'), sent: 0, after: false }] }), right()],
  ['page created by the worker', left({ page: page('CA11111 registered', { url: 'file:///home/user/work/x.html' }) }), right()],
  ['local page served by the worker', left({ page: page('CA11111 registered', { url: 'http://127.0.0.1:8000/' }) }), right()],
  ['main check marked unseen', left(), { ...right({ is: 'unseen' }), unsure: 'was the car registered' }],
  ['one check missing', left(), right(), { rules: ['CA11111 registered', 'CA22222 registered'] }],
  ['number in answer lacks evidence', left({ gives: ['answer'], said: '37 cars in total.' }), { ...right(), answer: '37 cars in total.' }],
])('Treat %s as unverified despite approval', (_, l, v, more = {}) => {
  const out = judge(ask(l, more), l, v, 'en');
  expect(out.result).toBe('show');
  expect(out.checks.some((c) => c.main && c.is === 'unseen') || /37/.test(out.show ?? '')).toBe(true);
});
test('Reject incorrect or missing files unless deletion was requested', () => {
  expect(result(left(), right({ is: 'wrong' }))).toBe('send_back');
  const lost = left({ files: compare([{ name: 'a.txt', size: 1 }, { name: 'b.txt', size: 2 }], [{ name: 'Documents/a.txt', size: 1 }]) });
  expect(judge(ask(lost, { text: 'Sort files into folders by type' }), lost, right(), 'en')).toMatchObject({ result: 'send_back', say: '1 file is missing' });
  expect(result(lost, right(), { text: 'Delete the old files' })).toBe('pass');
  expect(result(lost, right(), { text: 'Do not delete the old files' })).toBe('send_back');
});
test('Accept local pages as evidence only when requested', () => {
  expect(homemade('http://127.0.0.1:8088/parking', 'Open http://127.0.0.1:8088/parking')).toBe(false);
  expect(homemade('http://127.0.0.1:8000/', 'Open http://127.0.0.1:8088/parking')).toBe(true);
  expect(homemade('data:text/html,ok', '')).toBe(true);
  expect(homemade('https://example.com/', '')).toBe(false);
});
test('Distinguish missing, moved, added, changed and duplicate files', () => {
  const f = (name: string, size = 10) => ({ name, size });
  expect(compare([f('a.txt'), f('b.txt'), f('c.txt'), f('d.txt')], [f('Documents/a.txt'), f('b.txt', 11), f('d.txt'), f('Elsewhere/d.txt'), f('New.txt')])).toEqual({
    lost: ['c.txt'], moved: [['a.txt', 'Documents/a.txt']], added: ['Elsewhere/d.txt', 'New.txt'], changed: ['b.txt'], twice: ['Elsewhere/d.txt'], count: [4, 5], cut: false });
});
test('Restore the original answer after added names or changed numbers', () => {
  const l = left({ gives: ['answer'], said: 'I checked all three.\nMeadow Cafe $68, Riverside $92.', page: page('Meadow Cafe $68\nRiverside $92') }), v = right({ quotes: ['Meadow Cafe $68', 'Riverside $92'] });
  expect(judge(ask(l), l, { ...v, answer: '**Meadow Cafe** $68, Riverside $92.' }).answer).toBe('**Meadow Cafe** $68, Riverside $92.');
  for (const answer of ['Meadow Cafe $92, Riverside $92.', 'Meadow Cafe $68, Bistro $92.', '']) expect(judge(ask(l), l, { ...v, answer })).toMatchObject({ result: 'pass', answer: l.said });
});
test('Ignore cursor movement but detect new text', () => {
  expect(alike(thumb(image(10)), thumb(image(10, 40)))).toBe(true);
  expect(alike(thumb(image(10, 4)), thumb(image(11, 4)))).toBe(true);
  expect(alike(thumb(image(10)), thumb(image(200)))).toBe(false);
  expect(alike(thumb(Buffer.from('webp')), thumb(Buffer.from('webp')))).toBe(false);
});
