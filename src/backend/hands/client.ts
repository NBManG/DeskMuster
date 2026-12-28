import * as zh from '../names-zh.ts';
import { createHash, randomBytes } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { mkdir, open, rename, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { Agent } from '../machines/index.ts';
import { HandsError, type Hands, type HandsEvent, type HandsQuestion, type Job, type JobState, type Page } from './index.ts';

interface Task { id?: string; state: string; last_event?: number }
interface Row {
  seq: number; at: number; type: string; task: string;
  state?: string; reason?: string; question?: Asked | string; result?: { text: string; code: string | null };
  steps?: { id: string; text: string; state: string }[]; n?: number; text?: string; name?: string; code?: string; count?: number; what?: string; more?: number;
}
interface Asked { id: string; kind: 'question' | 'approval'; text: string; command?: string; danger?: string }

const STATES: Record<string, JobState> = { waiting_model: 'needs-token' };
const STEPS: Record<string, 'todo' | 'doing' | 'done' | 'failed'> = { waiting: 'todo', completed: 'done', failed: 'failed' };
const DANGERS = ['pay', 'send', 'login', 'delete', 'again', 'unknown'] as const;
const WHY: Record<string, HandsError['why']> = {
  unknown_task: 'not-now', busy: 'not-now', wrong_state: 'not-now', task_exists: 'not-now', stale_question: 'not-now', no_model: 'not-now',
  no_file: 'not-found', no_shot: 'not-found', file_exists: 'exists', too_large: 'too-big', cannot_read: 'cannot-read',
};
const STUCK = ['no_progress', 'stuck', 'invalid_plan', 'refused'];
/** The guest sends a blank line every 15 seconds even when idle. */
const SILENT = 40_000;

const state = (name: string) => STATES[name] ?? (name as JobState);

async function call(agent: Agent, method: string, path: string, body?: string | Blob, limit = 30_000): Promise<Response> {
  let answer: Response;
  try {
    answer = await fetch(agent.url + path, { method, ...(body === undefined ? {} : { body }), signal: AbortSignal.timeout(limit), redirect: 'error',
      headers: { authorization: `Bearer ${agent.token}`, 'content-type': typeof body === 'string' ? 'application/json' : 'application/octet-stream' } });
  } catch (error) { throw new HandsError('offline', error instanceof Error ? error.name : ''); }
  if (answer.ok) return answer;
  const { error = '' } = (await answer.json().catch(() => ({}))) as { error?: string };
  throw new HandsError(WHY[error] ?? 'unknown', `${answer.status} ${error}`);
}
async function all<T>(reading: Promise<T>): Promise<T> {
  try { return await reading; } catch (error) { throw new HandsError('offline', error instanceof Error ? error.name : ''); }
}
/** A successful write may cover only part of the buffer. */
async function whole(out: FileHandle, piece: Uint8Array): Promise<void> {
  for (let n = 0; n < piece.length;) {
    const { bytesWritten } = await out.write(piece.subarray(n));
    if (!bytesWritten) throw new HandsError('unknown', 'nothing was written');
    n += bytesWritten;
  }
}
const json = async <T>(answer: Response): Promise<T> => (await all(answer.json())) as T;
const file = (name: string) => name.split('/').map(encodeURIComponent).join('/');

export function createHands(): Hands {
  const tell = async (agent: Agent, job: string, what: string, body: object, limit?: number) => json<Task>(await call(agent, 'POST', `/v1/tasks/${encodeURIComponent(job)}/${what}`, JSON.stringify(body), limit));
  return {
    async now(agent) {
      const task = await json<Task>(await call(agent, 'GET', '/v1/task'));
      return task.id === undefined ? null : { job: task.id, state: state(task.state) };
    },
    async last(agent) { return (await json<Task>(await call(agent, 'GET', '/v1/task'))).last_event ?? 0; },
    async tidy(agent, names) { await call(agent, 'POST', '/v1/tidy', names && JSON.stringify({ names })); },
    async start(agent, job) { await call(agent, 'POST', '/v1/tasks', JSON.stringify(wanted(job))); },
    async hint(agent, job, text) { await tell(agent, job, 'hint', { text }, 260_000); },
    async pause(agent, job) {
      const now = await tell(agent, job, 'pause', {}, 260_000);
      if (now.state !== 'paused' && now.state !== 'asking') throw new HandsError('not-now', now.state);
      return now.state;
    },
    async resume(agent, job, { touched, note }) { await tell(agent, job, 'resume', { touched, note }); },
    async answer(agent, job, question, answer) { await tell(agent, job, 'answer', { question, ...answer }); },
    async stop(agent, job) { await tell(agent, job, 'stop', {}, 90_000); },
    async renew(agent, token) { await call(agent, 'PUT', '/v1/model', JSON.stringify({ token })); },
    watch,
    async files(agent) {
      const { files } = await json<{ files: { name: string; size: number; changed?: number }[] }>(await call(agent, 'GET', '/v1/files'));
      return files.map(({ name, size, changed }) => ({ name, size, ...(changed === undefined ? {} : { changed }) }));
    },
    async everywhere(agent) {
      type Rows = { name: string; size: number; changed?: number }[];
      const row = (name: string, { size, changed }: Rows[number]) => ({ name, size, ...(changed === undefined ? {} : { changed }) });
      const { files, others = {} } = await json<{ files: Rows; others?: Record<string, Rows> }>(await call(agent, 'GET', '/v1/files?more=1&sum=0', undefined, 30_000));
      return [...files.map((x) => row(x.name, x)), ...Object.entries(others).flatMap(([place, rows]) => rows.map((x) => row(`${place}/${x.name}`, x)))];
    },
    async put(agent, name, from) { await call(agent, 'PUT', `/v1/files/${file(name)}`, await openAsBlob(from), 300_000); },
    async fetch(agent, name, to) {
      const answer = await call(agent, 'GET', `/v1/files/${file(name)}`, undefined, 300_000);
      const part = join(dirname(to), `.${basename(to)}.${randomBytes(4).toString('hex')}`);
      const hash = createHash('sha256');
      let size = 0;
      try {
        const out = await open(part, 'wx');
        try {
          await all((async () => { for await (const piece of answer.body ?? []) { hash.update(piece); size += piece.length; await whole(out, piece); } })());
          await out.sync();
          // The checksum covers the transfer. Check the file on disk separately.
          if ((await out.stat()).size !== size) throw new HandsError('unknown', 'short file');
        } finally { await out.close(); }
        if (hash.digest('hex') !== answer.headers.get('x-sha256')) throw new HandsError('offline', 'checksum');
        await rename(part, to);
      } finally { await rm(part, { force: true }); }
    },
    async shot(agent, name) { return new Uint8Array(await all((await call(agent, 'GET', `/v1/shots/${name === null ? 'now' : encodeURIComponent(name)}`)).arrayBuffer())); },
    async page(agent) {
      try {
        const { state: how, page } = await json<{ state?: string; page?: (Omit<Page, 'text'> & { text: string | null }) | null }>(await call(agent, 'GET', '/v1/page', undefined, 10_000));
        return how === 'ok' && page && typeof page.text === 'string' ? { url: page.url, title: page.title, text: page.text, cut: page.cut, fields: page.fields } : null;
      } catch (e) { if (e instanceof HandsError && e.why === 'offline') throw e; return null; } // Older images return 404.
    },
    async read(agent, name, folder) {
      const got = await json<{ text: string; pictures: { type: string; data: string }[]; cut: boolean }>(await call(agent, 'GET', `/v1/read/${file(name)}`, undefined, 200_000));
      await mkdir(folder, { recursive: true });
      const pictures: string[] = [];
      for (const [i, picture] of got.pictures.entries()) {
        pictures.push(`${i + 1}.png`);
        await writeFile(join(folder, `${i + 1}.png`), Buffer.from(picture.data, 'base64'));
      }
      return { text: got.text, pictures, cut: got.cut };
    },
  };
}

function wanted(job: Job) {
  return { id: job.id, ...(job.language ? { language: job.language } : {}), text: job.text, files: job.files, previous: job.previous, ...(job.look ? { look_only: true } : {}), ...(job.steady ? { steady: true } : {}),
    model: { name: job.model.name, token: job.model.token, ...(job.model.points === 'thousandths' ? { coordinate_scale: 1000 } : {}) } };
}

export function event(row: Row): HandsEvent | null {
  const head = { seq: row.seq, at: Math.round(row.at * 1000), job: row.task };
  if (row.type === 'state') {
    const now = state(row.state ?? '');
    if (now === 'asking') return { ...head, type: 'state', state: now, question: question(row.question as Asked) };
    if (now === 'done') return { ...head, type: 'state', state: now, summary: row.result?.text ?? '' };
    if (now === 'failed') {
      const code = row.result?.code ?? '';
      return { ...head, type: 'state', state: now, why: code === 'model_http_402' ? 'budget' : code.startsWith('model_') ? 'model' : STUCK.includes(code) ? 'stuck' : 'unknown', detail: row.result?.text ?? '' };
    }
    return { ...head, type: 'state', state: now };
  }
  if (row.type === 'plan') return { ...head, type: 'plan', steps: (row.steps ?? []).map(({ id, text, state: s }) => ({ id, text, state: STEPS[s] ?? 'doing' })) };
  if (row.type === 'action') return { ...head, type: 'action', n: row.n ?? 0, text: row.text ?? '' };
  if (row.type === 'did') return { ...head, type: 'did', more: row.more ?? 0 };
  if (row.type === 'shot') return { ...head, type: 'shot', name: row.name ?? '' };
  if (row.type === 'trouble') return { ...head, type: 'trouble', code: row.code ?? '', count: row.count ?? 1 };
  if (row.type === 'submitted') return { ...head, type: 'submitted', what: row.what ?? '' };
  return null;
}
function question(asked: Asked): HandsQuestion {
  if (asked.kind === 'question') return { id: asked.id, kind: 'ask', text: asked.text, danger: null };
  if (asked.command !== undefined) return { id: asked.id, kind: 'approve', text: asked.text, command: asked.command, danger: DANGERS.find(d => d === asked.danger) ?? 'unknown' };
  // Older guests append the command to Chinese approval and resubmission questions.
  const at = zh.approvalCommand.exec(asked.text), cut = at ? at.index + (at[1] ?? '').length : -1;
  return { id: asked.id, kind: 'approve', text: at ? asked.text.slice(0, cut) : asked.text, ...(at ? { command: asked.text.slice(cut + zh.commandLabel.length) } : {}), danger: DANGERS.find((d) => d === asked.danger) ?? 'unknown' };
}

const watch: Hands['watch'] = (agent, after, got) => {
  const stop = new AbortController();
  let seq = after;
  const once = async () => {
    const link = new AbortController();
    const cut = () => link.abort();
    stop.signal.addEventListener('abort', cut);
    let timer = setTimeout(cut, SILENT);
    try {
      const answer = await fetch(`${agent.url}/v1/events?after=${seq}`, { headers: { authorization: `Bearer ${agent.token}` }, signal: link.signal, redirect: 'error' });
      if (!answer.ok) return;
      const decoder = new TextDecoder();
      let rest = '';
      for await (const piece of answer.body ?? []) {
        clearTimeout(timer); // Exclude time spent handling the event.
        const lines = (rest + decoder.decode(piece, { stream: true })).split('\n');
        rest = lines.pop()!;
        for (const line of lines) {
          if (stop.signal.aborted) return;
          if (!line.trim()) continue;
          const row = JSON.parse(line) as Row;
          if (row.seq <= seq) continue;
          const one = event(row);
          if (one) await got(one);
          seq = row.seq;
        }
        timer = setTimeout(cut, SILENT);
      }
    } finally { clearTimeout(timer); stop.signal.removeEventListener('abort', cut); }
  };
  void (async () => {
    while (!stop.signal.aborted) {
      await once().catch(() => {}); // Resume at the first unprocessed event.
      if (!stop.signal.aborted) await new Promise((r) => setTimeout(r, 500));
    }
  })();
  return () => stop.abort();
};
