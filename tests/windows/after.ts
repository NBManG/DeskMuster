// Exercise crash recovery and handoff with real guests and a scripted model.
// Usage: after.mjs <data> <qemu> <network> <images> <keeper script> <docx> [cases...]
import { execFileSync, fork, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import type { CallName, Calls, Computer, Reply, State, Task } from '../../src/contract/index.ts';
import { find, sweep } from '../../scripts/sweep.mjs';
import { differs } from './still.ts';
import { answer as boss, type Asked } from '../fake/model.ts';

const [data, qemu, net, images, script, doc, ...only] = process.argv.slice(2) as [string, string, string, string, string, string, ...string[]];
const t0 = Date.now(), good = readFileSync(doc).toString('base64');
const say = (text: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}  ${text}`);
const check = (name: string, yes: boolean, more = '') => { say(`${yes ? 'PASS  ' : 'FAIL'} ${name}${more && ` (${more})`}`); if (!yes) process.exitCode = 1; };
const rest = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

let offline = false, think = 0;
let asked = 0;
const prompts: string[] = [];
const ADD = (name: string, lines: string[]) => `import zipfile, io
name, lines = ${JSON.stringify(name)}, ${JSON.stringify(lines)}
old = zipfile.ZipFile(io.BytesIO(open(name, 'rb').read()))
out = io.BytesIO()
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as new:
    for i in old.infolist():
        data = old.read(i)
        if i.filename == 'word/document.xml':
            text, more = data.decode(), ''.join('<w:p><w:r><w:t>' + l + '</w:t></w:r></w:p>' for l in lines)
            at = text.rfind('<w:sectPr') if '<w:sectPr' in text else text.rfind('</w:body>')
            data = (text[:at] + more + text[at:]).encode()
        new.writestr(i.filename, data)
open(name, 'wb').write(out.getvalue())
`;
type Call = [string, object];
interface Body { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[]; model: string }
const flat = (c: unknown): string => typeof c === 'string' ? c : Array.isArray(c) ? c.map((p: { text?: string }) => p.text ?? '').join('\n') : '';
function hands(body: Body): Call {
  asked++;
  const tools = new Set((body.tools ?? []).map((t) => t.function.name)), texts = body.messages.map((m) => [m.role, flat(m.content)] as const);
  const all = texts.map(([, t]) => t).join('\n').replace(/\\+u([0-9a-f]{4})/g, (_, x: string) => String.fromCharCode(parseInt(x, 16)));
  const results = texts.filter(([r]) => r === 'tool').map(([, t]) => t), seen = results.join('\n').match(/obs-[0-9a-f]{32}/g) ?? [];
  if (tools.has('propose_plan')) {
    const n = Math.max(0, ...[...all.matchAll(/\bn(\d+)s\d+\b/g)].map((m) => Number(m[1]))) + 1;
    const steps = all.includes('Approval request') && !all.includes('The user declined') ? ['SEND', 'SAVE'] : /Question (?:for me|in English|with attachment)/.test(all) ? ['ASK', 'WAIT', 'SAVE'] : /Resume [A-D]\b/.test(all) ? [...Array<string>(12).fill('WAIT'), 'SAVE'] : ['WAIT', 'SAVE'];
    return ['propose_plan', { steps: steps.map((d, i) => ({ id: `n${n}s${i}`, profile: 'terminal_use', description: d, dependencies: i ? [`n${n}s${i - 1}`] : [] })), requirements: [] }];
  }
  if (tools.has('assess')) {
    const text = texts.find(([r, t]) => r === 'user' && t.startsWith('{'))?.[1] ?? '{}';
    let end = text.length;
    for (;;) { try { JSON.parse(text.slice(0, end)); break; } catch { end = text.lastIndexOf('}', end - 2) + 1; if (!end) throw new Error('no context'); } }
    const { context } = JSON.parse(text.slice(0, end)) as { context: { plan: { steps: { id: string }[] }; results: Record<string, unknown>[]; requirements: { requirement_id: string }[] } };
    const evidence = context.plan.steps.flatMap(({ id }) => { const row = context.results.filter((r) => (r.step_id ?? r.id) === id).map((r) => /obs-[0-9a-f]{32}/.exec(JSON.stringify(r))?.[0]).find(Boolean); return row ? [{ step_id: id, observation_id: row }] : []; });
    return ['assess', { conclusion: 'Completed as requested.', requirements: context.requirements.map((r) => ({ requirement_id: r.requirement_id, status: 'satisfied', reason: 'Checked', evidence })) }];
  }
  const step = texts.filter(([r, t]) => r === 'user' && t.includes('\n\nStep ')).map(([, t]) => /\n\nStep [\w.-]+:\n(.*)/s.exec(t)?.[1] ?? '').at(-1) ?? '';
  if (results.length && !(step.startsWith('ASK') && seen.length === 0 && results.length < 1)) return ['terminate', { status: 'completed', conclusion: 'Done', evidence: seen.slice(-1), state: '', facts: [] }];
  if (step.startsWith('SEND')) return ['terminal', { command: 'run', shell_command: 'curl -F a=b http://127.0.0.1:9/up' }];
  if (step.startsWith('ASK')) return ['ask_user', { question: 'Should I write it in English or Chinese?' }];
  const name = /these exact names: ([^\n\\]+\.docx)/.exec(all)?.[1] ?? 'unnamed.docx';
  const lines = [.../Edit only what needs changing in the existing files/.test(all) ? [/Edit “Revision A\.docx”: ([^\n\\]+)/.exec(all)?.[1] ?? ''] : [], .../Additional user instruction: ([^\n\\"]+)/.exec(all)?.slice(1, 2) ?? []];
  if (step.startsWith('SAVE')) prompts.push(all);
  if (step.startsWith('SAVE') && lines.length) return ['terminal', { command: 'run', shell_command: `cd /home/user/work && ${/Edit only what needs changing in the existing files/.test(all) ? 'true' : `printf %s ${good} | base64 -d > '${name}'`} && printf %s ${Buffer.from(ADD(name, lines)).toString('base64')} | base64 -d > /tmp/add.py && python3 /tmp/add.py && echo ok` }];
  if (step.startsWith('WAIT') && all.includes('Open terminal')) return ['terminal', { command: 'run', shell_command: 'DISPLAY=:0 setsid xfce4-terminal >/dev/null 2>&1 & sleep 5; echo ok' }];
  if (step.startsWith('WAIT') && all.includes('Long command')) return ['terminal', { command: 'run', shell_command: 'sleep 270; echo ok' }];
  if (step.startsWith('WAIT') && /Resume [A-D]\b/.test(all)) return ['terminal', { command: 'run', shell_command: 'sleep 1; echo ok' }];
  if (step.startsWith('WAIT') && all.includes('Stalled')) return ['terminal', { command: 'run', shell_command: 'sleep 40; echo ok' }];
  return ['terminal', { command: 'run', shell_command: step.startsWith('WAIT') ? 'sleep 7; ls /home/user/work; echo ok' : `printf %s ${good} | base64 -d > '/home/user/work/${name}' && echo ok` }];
}
const server = createServer((request, response) => {
  void (async () => {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part as Buffer);
    if (offline) { response.destroy(); return; }
    const reply = (value: unknown) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    if (request.url?.endsWith('/key')) { reply({ data: { limit_remaining: 100 } }); return; }
    const body = JSON.parse(Buffer.concat(parts).toString()) as Body, tool = body.tools?.[0]?.function.name ?? '';
    const usage = { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050, cost: 0 };
    if (body.tools?.length === 1 && ['arrange', 'verdict', 'look'].includes(tool) || JSON.stringify(body.tools ?? []).includes('"known"')) {
      if (!['arrange', 'verdict', 'look'].includes(tool)) await rest(think);
      reply({ ...boss(body as unknown as Asked) as object, usage });
      return;
    }
    await rest(150);
    try {
      const message = body.tools?.length ? { role: 'assistant', content: null, tool_calls: [(([name, args]) => ({ id: `c${Date.now()}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }))(hands(body))] } : { role: 'assistant', content: 'All steps are complete.' };
      reply({ id: 'fake', object: 'chat.completion', created: 1, model: body.model, provider: 'Fake', choices: [{ index: 0, finish_reason: body.tools?.length ? 'tool_calls' : 'stop', message }], usage });
    } catch (e) { say(`Fake model error: ${String(e)}`); response.writeHead(400).end('{}'); }
  })();
});
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const KEY = 'sk-or-v1-test-good-demo';
const lasts: number[] = [], heard = new Map<string, number>(), pauses: string[] = [], resumes: string[] = [], redone = new Set<string>();
class Remote {
  state = {} as State;
  gone = false;
  readonly #child: ChildProcess;
  readonly #waiting = new Map<number, (x: never) => void>();
  readonly #exit: Promise<string>;
  #id = 0;
  constructor() {
    this.#child = fork(process.argv[1]?.replace(/after\.mjs$/, 'after-backend.mjs') as string, [data, qemu, net, images, script, url, KEY]);
    this.#exit = new Promise((ok) => this.#child.on('exit', (code, signal) => { this.gone = true; ok(`${signal ?? code}`); for (const w of this.#waiting.values()) w({ ok: false, why: 'gone' } as never); }));
    this.#child.on('message', (m: { update?: Partial<State>; id?: number; reply?: never; note?: string; value?: never }) => {
      if (m.update) { Object.assign(this.state, m.update); for (const t of this.state.tasks) if (t.redo) redone.add(t.title); }
      if (m.id !== undefined) { this.#waiting.get(m.id)?.(m.reply as never); this.#waiting.delete(m.id); }
      if (m.note === 'last') lasts.push(m.value as never);
      if (m.note === 'heard') { const [job, seq] = m.value as unknown as [string, number]; heard.set(job, seq); }
      if (m.note === 'pause') pauses.push(m.value as never);
      if (m.note === 'resume') resumes.push(m.value as never);
      if (m.note === 'relay') say(`      relay ${JSON.stringify(m.value)}`);
    });
  }
  #ask<T>(call: string, args: unknown): Promise<T> { if (this.gone) throw new Error('Backend exited'); const id = ++this.#id; return new Promise((ok) => { this.#waiting.set(id, ok as never); this.#child.send({ id, call, args }); }); }
  call<K extends CallName>(name: K, args: Calls[K]): Promise<Reply> { return this.#ask(name, args); }
  type(computer: string, text: string): Promise<Reply> { return this.#ask('typeText', { computer, text }); }
  guest(name: string | null): Promise<{ now: { job: string; state: string } | null; shot: string | null }[]> { return this.#ask('guest', name); }
  async grant(id: string, path: string): Promise<void> { await this.#ask('grant', [id, path]); }
  async close(how: 'quit' | 'signal'): Promise<void> { await this.#ask('close', how); this.#child.disconnect(); await this.#exit; }
  async kill(): Promise<string> { this.#child.kill('SIGKILL'); return this.#exit; }
}
let b!: Remote;
const log = new Map<string, string>();
const show = () => {
  const mark = (k: string, v: string) => { if (log.get(k) !== v) { log.set(k, v); say(`      ${v}`); } };
  for (const c of b.state.computers) mark(c.id, `${c.name} ${c.state} ${c.control} ${c.why ?? ''}`);
  for (const t of b.state.tasks) mark(t.id, `${t.title} ${t.state} ${t.redo ?? ''} ${t.steps.filter((s) => s.state === 'done').length}/${t.steps.length} ${t.question?.text ?? ''}`);
};
setInterval(() => { if (b?.state.tasks) show(); }, 100).unref();
const until = async (what: string, yes: () => boolean, seconds = 90) => { for (const end = Date.now() + seconds * 1000; !yes(); await rest(50)) if (Date.now() > end) { show(); throw new Error(`Timed out waiting for: ${what}`); } };
async function open(): Promise<void> { b = new Remote(); await until('Backend started', () => !!b.state.tasks, 20); }
const task = (title: string): Task | undefined => b.state.tasks.find((t) => t.title.startsWith(title));
const pc = (n: number): Computer => b.state.computers.find((c) => c.name === `Office ${n}`) as Computer;
const tell = async (text: string, title: string) => { await b.call('tell', { text, to: null, task: null, files: [] }); await until(`ready${title}`, () => !!task(title), 20); };
const again = async (n: number) => { const got = await b.call('start', { computer: pc(n).id }); if (!got.ok) throw new Error(`Office ${n} could not start: ${got.why}`); };
const busy = (title: string) => { const t = task(title); return t?.state === 'working' && t.steps.some((s) => s.state === 'doing' && /WAIT/.test(s.text)); };
const done = (title: string) => () => { const t = task(title); if (t?.state === 'asking' && t.question?.kind !== 'ask') throw new Error(`${title} failed: ${t.question?.text}`); return t?.state === 'done'; };
const tries = (title: string) => { const t = task(title); return !t || redone.has(t.title) || heard.has(`${t.id}-2`); };
const nets = () => find(net, t0).filter((p) => p.name === 'quicksand-net.exe').map((p) => p.pid);

const words = (title: string): string => {
  const id = task(title)?.id ?? '', name = task(title)?.files[0]?.name ?? '';
  const zip = readFileSync(join(data, 'tasks', id, name));
  for (let at = zip.indexOf('PK\x01\x02', 0, 'latin1'); at >= 0; at = zip.indexOf('PK\x01\x02', at + 4, 'latin1')) {
    const size = zip.readUInt32LE(at + 20), n = zip.readUInt16LE(at + 28), from = zip.readUInt32LE(at + 42);
    if (zip.toString('utf8', at + 46, at + 46 + n) !== 'word/document.xml') continue;
    const start = from + 30 + zip.readUInt16LE(from + 26) + zip.readUInt16LE(from + 28), body = zip.subarray(start, start + size);
    return (zip.readUInt16LE(at + 10) ? inflateRawSync(body) : body).toString('utf8').replace(/<[^>]+>/g, '');
  }
  throw new Error('Invalid Word file');
};

const parts: Record<string, () => Promise<void>> = {
  async quit() {
    await tell('Prepare Quit A on Office 1', 'Quit A'); await tell('Prepare Quit B on Office 2', 'Quit B');
    await until('Both tasks running', () => busy('Quit A') && busy('Quit B'));
    await b.close('quit'); await rest(500);
    await open();
    const no = task('Quit B') as Task;
    await b.call('cancel', { task: no.id });
    await tell('Prepare Quit C on Office 2', 'Quit C');
    check('Sidebar explains restart after quit', task('Quit A')?.redo === 'restarted');
    await until('First task completed after restart', done('Quit A'));
    check('Quit during work, reopen, task finished on retry', true);
    await until('Third task finished', done('Quit C'));
    check('After cancellation, computer accepts new tasks', true);
  },
  async power() {
    await tell('Prepare Power loss A on Office 1', 'Power loss A'); await tell('Prepare Network loss B on Office 2', 'Network loss B');
    await until('Both tasks running', () => busy('Power loss A') && busy('Network loss B'));
    const { screen } = pc(1), before = nets();
    process.kill((screen as { pid: number }).pid, 'SIGKILL');
    await until('Office 1 stopped', () => pc(1).state !== 'on', 20);
    const cut = nets().filter((p) => before.includes(p));
    check('Remaining network process belongs to Office 2', cut.length === 1 && pc(2).state === 'on', cut.join());
    if (cut.length !== 1) throw new Error('Cannot identify the test network process, skipping');
    sweep(net, t0, { pid: cut[0] as number });
    await until('Office 2 stopped', () => pc(2).state !== 'on', 20);
    say(`      Office 1 ${pc(1).state} ${pc(1).why}, Office 2 ${pc(2).state} ${pc(2).why}`);
    for (const n of [1, 2]) await again(n);
    await until('Power loss retry finished', done('Power loss A')); check('Task finished after the guest restarted', true);
    await until('Network retry finished', done('Network loss B')); check('Task finished on retry after the network process exited', true);
  },
  async cut() {
    await tell('Prepare Warmup on Office 1', 'Warmup'); await until('Warmup finished', done('Warmup'));
    await rest(8000);
    await tell('Prepare Power loss D on Office 1', 'Power loss D'); await until('running', () => busy('Power loss D'));
    process.kill((pc(1).screen as { pid: number }).pid, 'SIGKILL');
    const was = heard.get(`${task('Power loss D')?.id}-1`) ?? 0, k = lasts.length;
    await until('stopped', () => pc(1).state !== 'on', 20);
    await again(1);
    await until('Office 1 running again', () => pc(1).state === 'on' && lasts.length > k);
    check('Event IDs reset after power loss', (lasts[k] ?? Infinity) < was, `ID ${was} fell to ${lasts[k]}`);
    await until('Retry after power loss finished', done('Power loss D'));
    await tell('Prepare Power loss E on Office 1', 'Power loss E'); await until('Next task finished', done('Power loss E'));
    check('Next task finished after power loss', !tries('Power loss E'));
  },
  async pause() {
    await tell('Prepare Pause A on Office 1', 'Pause A'); await until('running', () => busy('Pause A'));
    check('Pause', (await b.call('pause', { computer: pc(1).id })).ok && pauses.at(-1)?.endsWith('paused') === true && pc(1).control === 'paused', pauses.at(-1));
    const was = JSON.stringify(task('Pause A')?.steps), n = prompts.length;
    await rest(10_000);
    check('No progress during a 10-second pause', JSON.stringify(task('Pause A')?.steps) === was && prompts.length === n);
    check('Resume', (await b.call('resume', { computer: pc(1).id })).ok);
    await until('finished', done('Pause A')); check('Finished after resuming without a restart', !tries('Pause A') && task('Pause A')?.redo === null);
  },
  async cancel() {
    await tell('Prepare Cancel A on Office 2', 'Cancel A'); await until('running', () => busy('Cancel A'));
    const no = task('Cancel A') as Task, at = Date.now();
    check('Cancel', (await b.call('cancel', { task: no.id })).ok && !task('Cancel A'));
    await tell('Prepare Cancel B on Office 2', 'Cancel B'); await until('Next task running', () => busy('Cancel B'), 60);
    say(`      Cancellation to next start ${((Date.now() - at) / 1000).toFixed(1)} s`);
    await until('finished', done('Cancel B')); check('Next task finished on the same computer', true);
  },
  async redo() {
    await tell('Prepare Revision A on Office 1', 'Revision A'); await until('finished', done('Revision A'));
    const before = words('Revision A');
    await b.call('tell', { text: 'Edit Revision A: Add a line at the end with the June 20 deadline', to: null, task: task('Revision A')?.id ?? null, files: [] });
    await until('Revision target ready', () => !!task('Edit Revision A'), 20); await until('Revision complete', done('Edit Revision A'));
    const after = words('Edit Revision A');
    check('In-place edit preserved the original text and added one line', after.includes('Add a line at the end with the June 20 deadline') && after.replace('Add a line at the end with the June 20 deadline', '') === before && before.length > 10, `${before.length} characters to ${after.length} characters`);
    check('Requested an edit without asking for confirmation', /Edit only what needs changing in the existing files/.test(prompts.at(-1) ?? '') && !/ask before deleting or overwriting them\): [^\\n]*Revision A/.test(prompts.at(-1) ?? ''));
    check('Original output unchanged', words('Revision A') === before);
  },
  async pin() {
    const one: boolean[] = [], look = setInterval(() => one.push(pc(1).task === null), 50);
    await tell('Prepare Assigned A on Office 2', 'Assigned A'); await tell('Prepare Assigned B on Office 2', 'Assigned B');
    await until('First pinned task running', () => busy('Assigned A'));
    check('Second task waiting for Office 2', task('Assigned B')?.state === 'queued' && pc(1).state === 'on' && pc(1).task === null);
    await until('Both done', () => done('Assigned A')() && done('Assigned B')()); clearInterval(look);
    check('Both tasks ran on Office 2 while Office 1 stayed idle', one.length > 100 && one.every(Boolean), `checked ${one.length} times`);
  },
  async hint() {
    await tell('Prepare Extra notes on Office 1', 'Extra notes'); await until('running', () => busy('Extra notes'));
    await b.call('tell', { text: 'Update Extra notes: Add the field trip schedule below the title', to: null, task: task('Extra notes')?.id ?? null, files: [] });
    await until('finished', done('Extra notes')); check('Output includes the new instruction', words('Extra notes').includes('Add the field trip schedule below the title') && !tries('Extra notes'));
  },
  async refuse() {
    await tell('Prepare Approval request on Office 1', 'Approval request'); await until('question received', () => task('Approval request')?.question?.kind === 'ask', 40);
    check('Reply with custom text', (await b.call('answer', { task: task('Approval request')?.id ?? '', text: 'Save it without sending' })).ok && task('Approval request')?.state === 'working');
    await until('finished', done('Approval request')); check('Saved without sending after the user declined', /The user declined the last action and said: Save it without sending/.test(prompts.at(-1) ?? ''));
  },
  async note() {
    await tell('Prepare Approval request B on Office 1', 'Approval request B'); await until('question received', () => task('Approval request B')?.question?.kind === 'ask', 40);
    const id = task('Approval request B')?.id ?? '', computer = pc(1).id;
    check('Take over', (await b.call('takeOver', { computer })).ok);
    check('Add a note', (await b.call('tell', { text: 'I changed the title', to: computer, task: id, files: [] })).ok);
    await rest(3000);
    check('User still has control while approval is pending', pc(1).control === 'you' && task('Approval request B')?.state === 'asking');
    check('Approve the action', (await b.call('answer', { task: id, text: 'Yes' })).ok && pc(1).control === 'ai');
    await until('finished', done('Approval request B')); check('resumed and finished', true);
  },
  async attach() {
    await tell('Prepare Question with attachment on Office 1', 'Question with attachment'); await until('question received', () => task('Question with attachment')?.question?.kind === 'ask', 60);
    const mine = join(data, 'Question with attachment.docx');
    copyFileSync(doc, mine); await b.grant('file-attach', mine);
    check('Attach a file to the answer', (await b.call('tell', { text: 'Use the attached document', to: null, task: task('Question with attachment')?.id ?? null, files: [{ id: 'file-attach', name: 'Question with attachment.docx', kind: 'doc' }] })).ok);
    await until('finished', done('Question with attachment')); check('Guest sees the renamed file in the work folder', /Question with attachment \(2\)\.docx/.test(prompts.at(-1) ?? ''));
  },
  async stuck() {
    await tell('Prepare Open terminal on Office 1', 'Open terminal'); await until('Terminal open', done('Open terminal'));
    check('Take over and schedule a stop in 25 seconds', (await b.call('takeOver', { computer: pc(1).id })).ok && (await b.type(pc(1).id, 'sleep 25; pkill -STOP -f daemon.py\n')).ok);
    const at = Date.now() + 25_000;
    check('Hand back', (await b.call('handBack', { computer: pc(1).id })).ok);
    await tell('Prepare Stalled A on Office 1', 'Stalled A'); await until('running', () => busy('Stalled A'), 20);
    const { pid } = pc(1).screen as { pid: number };
    await until('Waiting for user', () => task('Stalled A')?.state === 'asking', 300);
    const took = (Date.now() - at) / 1000;
    check('Ask after about three minutes', took > 150 && took < 260 && !!task('Stalled A')?.question?.text.includes('hasn’t responded'), `${took.toFixed(0)} s, ${task('Stalled A')?.question?.text}`);
    check('retry', (await b.call('retry', { task: task('Stalled A')?.id ?? '' })).ok);
    await until('restarted', () => pc(1).state === 'on' && (pc(1).screen as { pid: number } | null)?.pid !== pid, 180);
    await until('finished', done('Stalled A'), 120); check('Task ran from scratch after the computer restarted', true);
  },
  async undo() {
    for (let k = 0; k < 10; k++) {
      const title = `Withdraw ${'ABCDEFGHIJ'[k]}`;
      await tell(`Prepare ${title} on Office 1`, title); await until('dispatched', () => task(title)?.state === 'working', 20);
      await rest(k * 60);
      await b.call('cancel', { task: task(title)?.id ?? '' });
      const from = Date.now(), took = await b.call('takeOver', { computer: pc(1).id }), ms = Date.now() - from;
      const n = asked, moved: string[] = [];
      const [first] = [await b.guest(`undo-${k}-0`)];
      const look = (got: typeof first) => { for (const g of got) if (g.now && !['stopped', 'done', 'failed'].includes(g.now.state)) moved.push(`${g.now.job} ${g.now.state}`); };
      look(first);
      for (let s = 0; s < 6; s++) { await rest(1000); look(await b.guest(null)); }
      const last = await b.guest(`undo-${k}-1`); look(last);
      const changed = first.map((g, i) => differs(Buffer.from(g.shot ?? '', 'base64'), Buffer.from(last[i]?.shot ?? '', 'base64'))).filter(Boolean);
      check(`Attempt ${k + 1}: Guest stayed still after takeover`, took.ok && pc(1).control === 'you' && !moved.length && asked === n && first.length === 2 && last.length === 2 && !changed.length, `Takeover took ${ms} ms, ${moved.join(', ') || 'no running tasks'}, additional model calls ${asked - n} times, screen${changed.length ? `changed: ${changed.join(', ')}` : 'only clock changed'}`);
      await b.call('handBack', { computer: pc(1).id });
    }
  },
  async asked() {
    await tell('Prepare Question for me on Office 1', 'Question for me'); const mine = () => task('Question for me');
    await until('question received', () => mine()?.question?.kind === 'ask', 60); const text = mine()?.question?.text;
    check('Take over during question', (await b.call('takeOver', { computer: pc(1).id })).ok && pc(1).control === 'you', `Question “${text}”, stop response ${pauses.at(-1)}`);
    await rest(3000);
    check('Hand back', (await b.call('handBack', { computer: pc(1).id })).ok);
    await until('Question pending', () => mine()?.state === 'asking' && mine()?.question?.kind === 'ask', 60);
    check('Question remains after handback', mine()?.question?.text === text, mine()?.question?.text);
    check('Answer', (await b.call('answer', { task: mine()?.id ?? '', text: 'English' })).ok);
    await until('finished', done('Question for me')); check('Completed after reply', !tries('Question for me'));
  },
  async regrab() {
    for (const title of ['Resume A', 'Resume B', 'Resume C']) {
      await tell(`Prepare ${title} on Office 1`, title); await until('running', () => busy(title) && (task(title)?.steps.filter((s) => s.state === 'done').length ?? 0) > 0);
      const computer = pc(1).id;
      await b.kill();
      b = new Remote();
      let clicks = 1; const from = Date.now();
      for (; !(await b.call('takeOver', { computer })).ok; clicks++) { if (Date.now() - from > 60_000) throw new Error('Takeover timed out after a minute'); await rest(500); }
      const given = Date.now(), n = asked, moved = new Set<string>();
      const look = (got: Awaited<ReturnType<Remote['guest']>>) => { for (const g of got) if (g.now && !['paused', 'asking', 'stopped', 'done', 'failed'].includes(g.now.state)) moved.add(`${g.now.job} ${g.now.state}`); };
      let first = await b.guest(`${title}-0`);
      for (const end = given + 6000; Date.now() < end; await rest(500)) { if (first.length < 2) first = await b.guest(`${title}-0`); look(first); look(await b.guest(null)); }
      const last = await b.guest(`${title}-1`); look(last);
      const changed = first.length === 2 && last.length === 2 ? first.map((g, i) => differs(Buffer.from(g.shot ?? '', 'base64'), Buffer.from(last[i]?.shot ?? '', 'base64'))).filter(Boolean) : ['disconnected, cannot compare'];
      check(`${title}: Take over after backend restart, guest remained still`, !moved.size && asked === n && !changed.length, `clicked ${clicks} times, ${given - from} ms until takeover, ${[...moved].join(', ') || 'no active tasks'}, additional model calls ${asked - n} times, screen${changed.length ? `changed: ${changed.join(', ')}` : 'only clock changed'}`);
      await until('State restored', () => !!b.state.tasks, 20);
      check('Hand back', (await b.call('handBack', { computer })).ok);
      await until(`${title} finished`, done(title), 120); check(`${title} resumed and finished, no restart`, !tries(title));
    }
  },
  async giveback() {
    const title = 'Resume D';
    await tell(`Prepare ${title} on Office 1`, title); await until('running', () => busy(title));
    const computer = pc(1).id;
    check('Take over', (await b.call('takeOver', { computer })).ok);
    await rest(1000); await b.kill(); await open();
    check('User retains control after backend restart', pc(1).control === 'you');
    const n = asked; await rest(3000); check('Inactive until handback', asked === n);
    let from = Date.now(), clicks = 1;
    for (; !(await b.call('handBack', { computer })).ok; clicks++) { if (clicks > 60) throw new Error('Handback failed'); await rest(500); from = Date.now(); }
    await until('resumed', () => asked > n, 120);
    check('Resumed after handback', true, `clicked ${clicks} times, after handback ${((Date.now() - from) / 1000).toFixed(1)} s`);
    await until('finished', done(title), 120); check('resumed and finished, no restart', !tries(title));
  },
  async next() {
    for (const [a, c] of [['Before cancel A', 'Queued A'], ['Before cancel B', 'Queued B'], ['Before cancel C', 'Queued C']] as const) {
      await tell(`Prepare ${a} on Office 1`, a); await tell(`Prepare ${c} on Office 1`, c);
      await until('dispatched', () => task(a)?.state === 'working', 20);
      await b.call('cancel', { task: task(a)?.id ?? '' });
      await until(`${c} finished`, done(c)); check(`${c} completed, no restart`, !tries(c));
    }
  },
  async long() {
    await tell('Prepare Long command on Office 1', 'Long command'); await until('running', () => busy('Long command'));
    await rest(10_000);
    const from = Date.now(), took = await b.call('takeOver', { computer: pc(1).id });
    check('Takeover failed after about four minutes, control stayed with AI', !took.ok && pc(1).control === 'ai', `${((Date.now() - from) / 1000).toFixed(0)} s`);
    await until('resumed automatically', done('Long command'), 120); check('Task resumed automatically and finished', !tries('Long command'));
  },
  async deaf() {
    await tell('Prepare Unresponsive A on Office 1', 'Unresponsive A'); await until('running', () => busy('Unresponsive A'));
    const { pid } = pc(1).screen as { pid: number }, at = Date.now();
    execFileSync('powershell.exe', ['-NoProfile', '-Command', `Add-Type -Name N -Namespace W -MemberDefinition '[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr h);'; exit [W.N]::NtSuspendProcess((Get-Process -Id ${pid}).Handle)`], { windowsHide: true });
    await until('Waiting for user', () => task('Unresponsive A')?.state === 'asking', 300);
    const took = (Date.now() - at) / 1000;
    check('Ask after about three minutes', took > 150 && took < 260 && !!task('Unresponsive A')?.question?.text.includes('hasn’t responded'), `${took.toFixed(0)} s, ${task('Unresponsive A')?.question?.text}`);
    check('retry', (await b.call('retry', { task: task('Unresponsive A')?.id ?? '' })).ok);
    await until('restarted', () => pc(1).state === 'on' && (pc(1).screen as { pid: number } | null)?.pid !== pid, 180);
    await until('finished', done('Unresponsive A'), 120); check('Task ran from scratch after the computer restarted', true);
  },
  async crash() {
    await tell('Prepare Crash A on Office 1', 'Crash A'); await tell('Prepare Crash B on Office 2', 'Crash B');
    await until('Both tasks running', () => busy('Crash A') && busy('Crash B'));
    const pids = [1, 2].map((n) => JSON.stringify(pc(n).screen)).join();
    await b.close('signal'); await rest(4000);
    await open();
    for (let k = 0; k < 4; k++) { await rest(300 + k * 400); await b.close('signal'); await rest(1000 + k * 500); await open(); }
    await until('Both tasks complete', () => done('Crash A')() && done('Crash B')());
    check('Both tasks resumed after five save and quit cycles without restarting the guest', !tries('Crash A') && !tries('Crash B') && pids === [1, 2].map((n) => JSON.stringify(pc(n).screen)).join());
  },
  async kill() {
    for (const [round, up] of [[30, 400, 900, 150, 1600, 600], [250, 1200, 60, 700, 300, 2000]].entries()) {
      const [one, two] = [`Killed process ${round} A`, `Killed process ${round} B`], pids = [1, 2].map((n) => JSON.stringify(pc(n).screen)).join(), ends: string[] = [];
      await tell(`Prepare ${one} on Office 1`, one); await tell(`Prepare ${two} on Office 2`, two);
      for (const [k, ms] of up.entries()) {
        await rest(ms); ends.push(await b.kill());
        const file = join(data, 'grants.json'), kept = existsSync(file) ? readFileSync(file, 'utf8') : '';
        if (/dm-|sk-/.test(kept)) check('Token store contains hashes only', false);
        await rest(100 + ((k * 370) % 1100)); await open();
      }
      say(`      terminated ${ends.length} times (${ends.join()}), state ${[one, two].map((t) => task(t)?.state).join(', ')}`);
      await until('Both tasks complete', () => done(one)() && done(two)());
      check(`Attempt ${round + 1}: backend terminated ${ends.length} times, both tasks resumed and finished, no restart, guest stayed up`, ends.every((x) => x === 'SIGKILL') && !tries(one) && !tries(two) && pids === [1, 2].map((n) => JSON.stringify(pc(n).screen)).join());
    }
  },
  async hold() {
    think = 6000;
    await tell('Prepare Question in English on Office 1', 'Question');
    const waiting = () => b.state.tasks.some((t) => t.title.startsWith('Question') && t.line === 'Answering a question from the AI');
    await until('Captain considering an answer', waiting);
    check('Take over during question', (await b.call('takeOver', { computer: pc(1).id })).ok && pauses.at(-1)?.endsWith('asking') === true, pauses.at(-1));
    await rest(9000);
    check('No delegated reply during takeover, no progress', waiting() && pc(1).control === 'you');
    think = 0;
    check('Hand back', (await b.call('handBack', { computer: pc(1).id })).ok);
    await until('Resumed after answer', () => busy('Question'));
    check('Take over again, guest paused', (await b.call('takeOver', { computer: pc(1).id })).ok && pauses.at(-1)?.endsWith('paused') === true, pauses.at(-1));
    check('Hand back again', (await b.call('handBack', { computer: pc(1).id })).ok && resumes.length > 0);
    await until('finished', done('Question')); check('Task complete', true);
    check('Take over while idle', (await b.call('takeOver', { computer: pc(1).id })).ok && pc(1).control === 'you');
    const n = prompts.length;
    await tell('Prepare After handback on Office 1', 'After handback'); await rest(8000);
    check('No dispatch during takeover', task('After handback')?.state !== 'working' && prompts.length === n && pc(1).control === 'you', task('After handback')?.state);
    check('After handback', (await b.call('handBack', { computer: pc(1).id })).ok);
    await until('Finished after handback', done('After handback')); check('Task waited for handback and finished without restarting', !tries('After handback'));
  },
  async blip() {
    await tell('Prepare Disconnect on Office 2', 'Disconnect');
    await until('running', () => busy('Disconnect'));
    const n = pauses.length, m = resumes.length;
    offline = true;
    void b.call('checkAgain', {});
    await until('Disconnect detected', () => b.state.trouble?.kind === 'offline', 20);
    offline = false;
    void b.call('checkAgain', {});
    await until('Recovery detected', () => b.state.trouble === null, 20);
    check('Connection restored during pause', pauses.length === n);
    await until('finished', done('Disconnect'));
    check('Recovered after brief disconnect, resumed and finished', resumes.length > m || pauses.length === n, `pauses ${pauses.length - n} times, resumes ${resumes.length - m} times`);
  },
};

if (existsSync(join(data, 'deskmuster.db'))) { console.log('Data directory must be empty'); process.exit(1); }
try {
  await open();
  await b.call('setKey', { provider: 'openrouter', key: KEY });
  await until('key', () => b.state.providers[0]?.state === 'ok', 20);
  await b.call('setSettings', { language: 'en' });
  await b.call('createComputers', { name: 'Office 1', flag: 'teal', count: 2, spec: { cores: 2, memory: 3, disk: 40, apps: [] }, image: null });
  await until('Both computers started', () => b.state.computers.length === 2 && b.state.computers.every((c) => c.state === 'on'));
  for (const [name, does] of Object.entries(parts)) {
    if (only.length && !only.includes(name)) continue;
    say(`== ${name}`);
    try { await does(); } catch (e) { check(name, false, (e as Error).message); break; }
  }
} catch (e) {
  check('Run incomplete', false, (e as Error).message);
} finally {
  await b.close('quit');
  check('Token file removed', !existsSync(join(data, 'grants.json')));
  await rest(500);
  if (!process.exitCode) rmSync(data, { recursive: true, force: true });
  say('Cleanup');
  process.exit(process.exitCode ?? 0);
}
