import { approval } from './zh/input.ts';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createHands, event } from '../../src/backend/hands/client.ts';
import type { HandsEvent } from '../../src/backend/hands/index.ts';

const dir = mkdtempSync(join(tmpdir(), 'hands-'));
const hands = createHands();
type Got = { method: string; path: string; body: string; token: string | undefined };
const seen: Got[] = [];
let reply: (got: Got, response: ServerResponse) => void;
const say = (status: number, value: unknown) => (_: Got, response: ServerResponse) => { response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value)); };
const server = createServer(async (request, response) => {
  let body = '';
  for await (const part of request) body += String(part);
  const got = { method: request.method ?? '', path: decodeURIComponent(request.url ?? ''), body, token: request.headers.authorization };
  seen.push(got);
  reply(got, response);
});
const agent = { url: '', token: 'machine-token' };
beforeAll(async () => { await new Promise<void>((done) => server.listen(0, '127.0.0.1', done)); agent.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; });
beforeEach(() => { seen.length = 0; });
afterAll(() => { server.close(); server.closeAllConnections(); rmSync(dir, { recursive: true, force: true }); });

test('Send the computer token and use 1000 only for normalized coordinates', async () => {
  reply = say(200, { id: 't-1', state: 'working' });
  const job = { id: 't-1', text: 'register', files: ['Roster.xlsx'], previous: null, model: { name: 'm', token: 'dm-x', points: 'thousandths' as const } };
  await hands.start(agent, job);
  await hands.start(agent, { ...job, model: { ...job.model, points: 'pixels' } });
  expect(seen.map((s) => [s.method, s.path, s.token])).toEqual(Array(2).fill(['POST', '/v1/tasks', 'Bearer machine-token']));
  expect(JSON.parse(seen[0]!.body)).toEqual({ id: 't-1', text: 'register', files: ['Roster.xlsx'], previous: null, model: { name: 'm', token: 'dm-x', coordinate_scale: 1000 } });
  expect(JSON.parse(seen[1]!.body)).toMatchObject({ model: { name: 'm', token: 'dm-x' } });
  expect(seen[1]!.body).not.toContain('coordinate_scale');
  await hands.start(agent, { ...job, steady: true });
  expect(JSON.parse(seen[2]!.body)).toMatchObject({ steady: true });
});

test('Include the move target only when supplied', async () => {
  reply = say(200, { state: 'idle' });
  await hands.tidy(agent, ['Count1.txt']);
  await hands.tidy(agent);
  expect(seen.map((s) => [s.method, s.path, s.body])).toEqual([['POST', '/v1/tidy', '{"names":["Count1.txt"]}'], ['POST', '/v1/tidy', '']]);
});

test('Map guest errors to backend errors', async () => {
  const why = async (status: number, error: string) => { reply = say(status, { error }); return hands.stop(agent, 't-1').then(() => null, (e: { why: string }) => e.why); };
  expect([await why(409, 'busy'), await why(404, 'unknown_task'), await why(404, 'no_file'), await why(409, 'file_exists'), await why(413, 'too_large'), await why(422, 'cannot_read'), await why(401, 'unauthorized')])
    .toEqual(['not-now', 'not-now', 'not-found', 'exists', 'too-big', 'cannot-read', 'unknown']);
  await expect(hands.now({ url: 'http://127.0.0.1:1', token: '' })).rejects.toMatchObject({ why: 'offline' });
});

test('Distinguish idle from waiting for a boot token', async () => {
  reply = say(200, { state: 'idle' });
  expect(await hands.now(agent)).toBeNull();
  reply = say(200, { id: 't-1', state: 'waiting_model' });
  expect(await hands.now(agent)).toEqual({ job: 't-1', state: 'needs-token' });
  reply = say(200, { id: 't-1', state: 'done', last_event: 2206 });
  expect(await hands.last(agent)).toBe(2206);
  reply = say(200, { state: 'idle' });
  expect(await hands.last(agent)).toBe(0);
});

test('Treat questions as paused and completion as final', async () => {
  reply = say(200, { id: 't-1', state: 'asking' });
  expect(await hands.pause(agent, 't-1')).toBe('asking');
  reply = say(200, { id: 't-1', state: 'paused' });
  expect(await hands.pause(agent, 't-1')).toBe('paused');
  reply = say(200, { id: 't-1', state: 'done' });
  await expect(hands.pause(agent, 't-1')).rejects.toMatchObject({ why: 'not-now' });
});

test('Preserve uploaded bytes and remove failed downloads', async () => {
  writeFileSync(join(dir, 'in'), 'content');
  reply = say(200, { ok: true });
  await hands.put(agent, 'folder/Roster 1.txt', join(dir, 'in'));
  expect(seen[0]).toMatchObject({ method: 'PUT', path: '/v1/files/folder/Roster 1.txt', body: 'content' });
  const data = Buffer.from('result'), sum = createHash('sha256').update(data).digest('hex');
  reply = (_, r) => { r.writeHead(200, { 'x-sha256': sum }).end(data); };
  await hands.fetch(agent, 'a', join(dir, 'out'));
  expect(readFileSync(join(dir, 'out'), 'utf8')).toBe('result');
  reply = (_, r) => { r.writeHead(200, { 'x-sha256': sum }).end('invalid'); };
  await expect(hands.fetch(agent, 'a', join(dir, 'bad'))).rejects.toMatchObject({ why: 'offline' });
  expect(readdirSync(dir).sort()).toEqual(['in', 'out']);
});

test('Save page images in reading order', async () => {
  reply = say(200, { text: 'Total 657', cut: false, pictures: [{ type: 'image/png', data: Buffer.from('one').toString('base64') }, { type: 'image/png', data: '' }] });
  expect(await hands.read(agent, 'Sheet.xlsx', join(dir, 'pages'))).toEqual({ text: 'Total 657', pictures: ['1.png', '2.png'], cut: false });
  expect(readFileSync(join(dir, 'pages/1.png'), 'utf8')).toBe('one');
});

const row = <T extends { type: string }>(seq: number, more: T) => ({ seq, at: 1798234904.564, task: 't-1', ...more });
test('Translate guest events for the backend', () => {
  const kinds = (code: string | null) => event(row(1, { type: 'state', state: 'failed', result: { text: 'text', code } }));
  expect(['model_http_402', 'model_connection', 'no_progress', 'refused', 'gave_up'].map((c) => (kinds(c) as { why: string }).why)).toEqual(['budget', 'model', 'stuck', 'stuck', 'unknown']);
  expect(event(row(2, { type: 'state', state: 'asking', question: { id: 'q', kind: 'approval', text: 'Pay now?', by: 'guard', danger: 'pay', label: 'x' } })))
    .toEqual({ seq: 2, at: 1798234904564, job: 't-1', type: 'state', state: 'asking', question: { id: 'q', kind: 'approve', text: 'Pay now?', danger: 'pay' } });
  expect(event(row(2, { type: 'state', state: 'asking', question: { id: 'q', kind: 'approval', text: 'Delete your files?', danger: 'delete', command: 'rm a' } })))
    .toMatchObject({ question: { text: 'Delete your files?', command: 'rm a', danger: 'delete' } });
  expect(event(row(2, { type: 'state', state: 'asking', question: { id: 'q', kind: 'approval', text: approval.withCommand, danger: 'delete' } })))
    .toMatchObject({ question: { text: approval.question, command: 'rm a' } });
  expect(event(row(3, { type: 'plan', steps: ['waiting', 'working', 'completed', 'failed', 'interrupted'].map((state, i) => ({ id: String(i), text: '', state })) })))
    .toMatchObject({ steps: ['todo', 'doing', 'done', 'failed', 'doing'].map((state) => ({ state })) });
  expect(event(row(4, { type: 'did', more: 7 }))).toMatchObject({ type: 'did', more: 7 });
  expect(event(row(4, { type: 'answer', question: 'q' }))).toBeNull();
});

test('Resume in order and replay unprocessed events', async () => {
  const lines = [1, 2, 3, 4].map((n) => `${JSON.stringify(row(n, { type: 'action', n, text: String(n) }))}\n`);
  let links = 0;
  reply = (got, r) => {
    const after = Number(new URL(got.path, 'http://x').searchParams.get('after'));
    r.writeHead(200);
    const text = lines.slice(after).join('');
    if (++links === 1) { r.write(`\n${text.slice(0, lines[0]!.length + 20)}`); setTimeout(() => r.destroy(), 30); } else r.write(text);
  };
  const got: number[] = [];
  let busy = 0, failed = false;
  const stop = hands.watch(agent, 0, async (e: HandsEvent) => {
    expect(++busy).toBe(1);
    await new Promise((r) => setTimeout(r, 5));
    busy--;
    if (e.seq === 3 && !failed) { failed = true; throw new Error('write failed'); }
    got.push(e.seq);
  });
  await expect.poll(() => got.length, { timeout: 5000 }).toBe(4);
  expect(got).toEqual([1, 2, 3, 4]);
  expect(links).toBe(3);
  stop();
  await new Promise((r) => setTimeout(r, 700));
  expect(links).toBe(3);
});
