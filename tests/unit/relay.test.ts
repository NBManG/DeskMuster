import { appendFileSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { Ledger } from '../../src/backend/relay/ledger.ts';
import { createRelay, type Options } from '../../src/backend/relay/relay.ts';

const KEY = 'sk-or-v1-test-good-demo';
const dir = mkdtempSync(join(tmpdir(), 'relay-'));
const ends: (() => void)[] = [];
afterAll(async () => { for (const end of ends) end(); await new Promise((r) => setTimeout(r, 50)); rmSync(dir, { recursive: true, force: true }); });
const listen = (server: Server) => new Promise<string>((done) => server.listen(0, '127.0.0.1', () => { ends.push(() => { server.close(); server.closeAllConnections(); }); done(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); }));

type Seen = { path: string; body: Record<string, unknown>; headers: IncomingHttpHeaders };
type Reply = { status?: number; body?: unknown; text?: string; wait?: number };
const ok = (cost?: number): Reply => ({ body: { id: 'x', provider: 'CoreWeave', choices: [{ message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2, ...(cost === undefined ? {} : { cost }) } } });
const ROUTES: Record<string, ReturnType<Options['route']>> = {
  'openrouter:a': { provider: 'openrouter', upstream: 'x/a', usd: { in: 1, out: 1 } },
  'openai:b': { provider: 'openai', upstream: 'b', usd: { in: 1, out: 1 } },
  'kimi:c': { provider: 'kimi', upstream: 'c', usd: null },
};
let count = 0;
async function setup(reply: (seen: Seen) => Reply | Promise<Reply>, more: Partial<Options> = {}) {
  const seen: Seen[] = [], logs: unknown[] = [], troubles: unknown[] = [];
  const url = await listen(createServer(async (request, response) => {
    let text = '';
    for await (const part of request) text += String(part);
    const one = { path: request.url ?? '', body: (text ? JSON.parse(text) : {}) as Record<string, unknown>, headers: request.headers };
    if (text) seen.push(one);
    const got = await reply(one);
    if (got.wait) await new Promise((r) => setTimeout(r, got.wait));
    response.writeHead(got.status ?? 200, { 'content-type': 'application/json' }).end(got.text ?? JSON.stringify(got.body ?? {}));
  }));
  const ledger = more.ledger ?? join(dir, `${count++}.jsonl`);
  const relay = createRelay({ url: () => url, route: (model) => ROUTES[model], maxOutput: 1000, log: (row) => logs.push(row), ...more, ledger });
  relay.onTrouble = (t) => troubles.push(t);
  for (const provider of ['openrouter', 'openai', 'kimi']) relay.setKey(provider, KEY);
  const port = await relay.listen(null);
  ends.push(() => relay.close(false));
  const ask = (token: string, model = 'openrouter:a', body: object = {}) => fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }], ...body }) });
  return { relay, ask, seen, logs, troubles, ledger, port };
}
const code = async (answer: Response) => ((await answer.json()) as { error: { code: string } }).error.code;

test('Accept internal and provider model names only', async () => {
  const t = await setup(() => ok(0.001));
  const token = t.relay.issue({ holder: 'a', model: 'openrouter:a', calls: 5, usd: 1 });
  expect((await t.ask(token, 'x/a')).status).toBe(200);
  expect(await code(await t.ask(token, 'b'))).toBe('wrong_model');
});

test('Restrict credentials to providers and strip identifying fields', async () => {
  const t = await setup(() => ok(0.001), { houses: { 'openrouter:a': ['coreweave/fp8'] } });
  const token = t.relay.issue({ holder: 'a', model: 'openrouter:a', calls: 5, usd: 1 });
  const answer = await t.ask(token, undefined, { user: 'someone', provider: { order: ['other provider'] }, metadata: { a: 1 }, max_tokens: 99999 });
  expect(answer.status).toBe(200);
  expect(t.seen[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
  expect(t.seen[0]!.body).toMatchObject({ model: 'x/a', max_tokens: 1000, provider: { only: ['coreweave/fp8'], allow_fallbacks: false, data_collection: 'deny', zdr: true, max_price: { prompt: 1, completion: 1 } } });
  expect(t.seen[0]!.body).not.toHaveProperty('user');
  expect(t.seen[0]!.body).not.toHaveProperty('metadata');
  const visible = (await answer.text()) + readFileSync(t.ledger, 'utf8') + JSON.stringify(t.logs);
  expect(visible.includes(KEY) || visible.includes(token) || visible.includes('hi"')).toBe(false);
});

test('Omit OpenRouter fields elsewhere and estimate missing costs', async () => {
  const t = await setup(() => ok());
  const token = t.relay.issue({ holder: 'a', model: 'openai:b', calls: 5, usd: 1 });
  expect((await t.ask(token, 'openai:b')).status).toBe(200);
  expect(t.seen[0]!.body).toEqual({ model: 'b', messages: [{ role: 'user', content: 'hi' }], max_completion_tokens: 1000 });
  expect(t.relay.used('a')).toEqual({ calls: 1, usd: 7e-6, unpriced: 0, over: null });
});

test('Count unpriced requests separately', async () => {
  const t = await setup(() => ok());
  const token = t.relay.issue({ holder: 'a', model: 'kimi:c', calls: 2, usd: 0.0001 });
  expect([(await t.ask(token, 'kimi:c')).status, (await t.ask(token, 'kimi:c')).status]).toEqual([200, 200]);
  expect(await code(await t.ask(token, 'kimi:c'))).toBe('task_calls_exhausted');
  expect(t.relay.used('a')).toEqual({ calls: 2, usd: 0, unpriced: 2, over: 'calls' });
});

test('Block invalid tokens, model changes and unexpected destinations', async () => {
  const t = await setup(() => ok(0));
  const old = t.relay.issue({ holder: 'a', model: 'openrouter:a', calls: 5, usd: 1 });
  const token = t.relay.issue({ holder: 'a', model: 'openrouter:a', calls: 5, usd: 1 });
  expect([(await t.ask('dm-wrong')).status, (await t.ask(KEY)).status, (await t.ask(old)).status, (await t.ask(token, 'openai:b')).status]).toEqual([403, 403, 403, 403]);
  expect((await fetch(`http://127.0.0.1:${t.port}/v1/key`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(404);
  t.relay.revoke('a');
  expect((await t.ask(token)).status).toBe(403);
  expect(t.seen).toEqual([]);
  expect(() => t.relay.issue({ holder: 'a', model: 'nobody:z', calls: 5, usd: 1 })).toThrow();
});

test('Require more budget after reaching a task limit', async () => {
  const t = await setup(() => ok(0.4));
  const token = t.relay.issue({ holder: 'a', model: 'openrouter:a', calls: 50, usd: 1 });
  const states: number[] = [];
  for (let i = 0; i < 4; i++) states.push((await t.ask(token)).status);
  expect(states).toEqual([200, 200, 200, 402]);
  expect((await t.ask(token, undefined, { max_tokens: 1 })).status).toBe(402);
  expect(t.relay.used('a')).toMatchObject({ calls: 3, over: 'usd' });
  const more = t.relay.issue({ holder: 'a', model: 'openrouter:a', calls: 50, usd: 2 });
  expect((await t.ask(more)).status).toBe(200);
  expect(t.relay.used('a').calls).toBe(4);
});

test('Restore task spending independently across restarts', async () => {
  const first = await setup(() => ok(0.6));
  const one = first.relay.issue({ holder: 'a', model: 'openrouter:a', calls: 2, usd: 50 });
  expect((await first.ask(one)).status).toBe(200);
  const second = await setup(() => ok(0.6), { ledger: first.ledger });
  expect(second.relay.used('a')).toEqual({ calls: 1, usd: 0.6, unpriced: 0, over: null });
  expect(second.relay.used('b').calls).toBe(0);
  const again = second.relay.issue({ holder: 'a', model: 'openrouter:a', calls: 2, usd: 50 });
  expect((await second.ask(again)).status).toBe(200);
  expect(await code(await second.ask(again))).toBe('task_calls_exhausted');
});

test('Use settled costs and reserve the maximum for interrupted calls', async () => {
  const t = await setup(() => ok(0.001));
  const token = t.relay.issue({ holder: 'a', model: 'openrouter:a', calls: 50, usd: 0.0025 });
  const states: number[] = [];
  for (let k = 0; k < 5; k++) states.push((await t.ask(token)).status);
  expect(states).toEqual([200, 200, 200, 402, 402]);
  expect(t.seen.length).toBe(3);
  const path = join(dir, 'left.jsonl');
  writeFileSync(path, '{"reserve":"x","usd":0.5,"task":"b"}\n');
  const again = await setup(() => ok(0.001), { ledger: path });
  expect((await again.ask(again.relay.issue({ holder: 'b', model: 'openrouter:a', calls: 50, usd: 0.5 }))).status).toBe(402);
});

test('Reserve concurrent requests against total and round limits', async () => {
  for (const testing of [{ totalUsd: 0.0025, copy: join(dir, 'c1.jsonl') }, { totalUsd: 9, copy: join(dir, 'c2.jsonl'), round: { name: 'r', usd: 0.0025 } }]) {
    writeFileSync(testing.copy, '');
    const t = await setup(() => ({ ...ok(0.001), wait: 50 }), { testing });
    const token = t.relay.issue({ holder: 'a', model: 'openrouter:a', calls: 50, usd: 50 });
    const states = await Promise.all(Array.from({ length: 10 }, async () => (await t.ask(token)).status));
    expect(states.filter((s) => s === 200).length).toBe(2);
    expect(t.seen.length).toBe(2);
  }
});

test('Restore test limits and fail closed when both ledgers disappear', async () => {
  const place = { ledger: join(dir, 'real.jsonl'), testing: { totalUsd: 1, copy: join(dir, 'copy.jsonl'), round: { name: 'first', usd: 0.5 } } };
  await expect(setup(() => ok(0.3), place)).rejects.toThrow('refusing to count from zero');
  writeFileSync(place.ledger, '');
  const first = await setup(() => ok(0.3), place);
  await expect(setup(() => ok(0.3), place)).rejects.toThrow('in use');
  const a = first.relay.issue({ holder: 'a', model: 'openrouter:a', calls: 50, usd: 50 });
  expect([(await first.ask(a)).status, (await first.ask(a)).status]).toEqual([200, 200]);
  expect(await code(await first.ask(a))).toBe('round_budget_exhausted');
  expect(first.relay.used('a').over).toBe('total');
  first.relay.close(false);
  await expect.poll(() => existsSync(`${place.ledger}.lock`)).toBe(false);
  rmSync(place.ledger);
  const second = await setup(() => ok(0.6), { ...place, testing: { ...place.testing, round: { name: 'next', usd: 50 } } });
  const b = second.relay.issue({ holder: 'b', model: 'openrouter:a', calls: 50, usd: 50 });
  expect((await second.ask(b)).status).toBe(200);
  expect(await code(await second.ask(b))).toBe('total_budget_exhausted');
  second.relay.close(false);
});

test('Separate identical task IDs across test runs', async () => {
  writeFileSync(join(dir, 'shared.jsonl'), '');
  const nth = (run: string) => ({ ledger: join(dir, 'shared.jsonl'), testing: { totalUsd: 1, copy: join(dir, 'shared-copy.jsonl'), run } });
  for (const run of ['one', 'two']) {
    const t = await setup(() => ok(0.3), nth(run));
    expect(t.relay.used('t-5')).toMatchObject({ calls: 0, usd: 0 });
    expect((await t.ask(t.relay.issue({ holder: 't-5', model: 'openrouter:a', calls: 1, usd: 50 }))).status).toBe(200);
    await expect.poll(() => t.relay.used('t-5')).toMatchObject({ calls: 1, usd: 0.3 });
    t.relay.close(false);
    await expect.poll(() => existsSync(join(dir, 'shared.jsonl.lock'))).toBe(false);
  }
});
test('Charge interrupted requests conservatively and ignore partial ledger lines', () => {
  const path = join(dir, 'crash.jsonl');
  const a = new Ledger(path);
  a.reserve('1', 0.5, 't'); a.settle('1', 0.1, {}); a.reserve('2', 0.5, 't'); a.close();
  appendFileSync(path, '{"settle":"2","us');
  const b = new Ledger(path);
  expect(b.of('t')).toEqual({ calls: 2, usd: 0.6, unpriced: 0 });
  b.reserve('3', null, 't'); b.close();
  const c = new Ledger(path);
  expect(c.of('t')).toEqual({ calls: 3, usd: 0.6, unpriced: 1 });
  c.close();
  copyFileSync(path, `${path}.other`);
  writeFileSync(path, readFileSync(path, 'utf8').replace('0.1', '0.0'));
  expect(() => new Ledger(path, `${path}.other`)).toThrow('disagree');
});

test('Report credential and network transitions once without provider details', async () => {
  let now: Reply = { status: 401, body: { error: { message: `bad ${KEY}` } } };
  const t = await setup((one) => (one.path === '/key' ? { body: { data: { label: KEY.slice(0, 9), limit_remaining: 5 } } } : now));
  const token = t.relay.issue({ holder: 'a', model: 'openrouter:a', calls: 50, usd: 5 });
  const denied = await t.ask(token);
  expect(denied.status).toBe(424);
  expect(await denied.text()).not.toContain('bad');
  await t.ask(token);
  expect(t.troubles).toEqual([{ kind: 'key', provider: 'openrouter' }]);
  now = ok(0.1);
  expect((await t.ask(token)).status).toBe(200);
  now = { status: 429, body: { error: { message: 'account 77' } } };
  const busy = await t.ask(token);
  expect([busy.status, (await busy.text()).includes('77')]).toEqual([429, false]);
  now = { status: 403, body: {} };
  expect((await t.ask(token)).status).toBe(403);
  expect(t.troubles).toEqual([{ kind: 'key', provider: 'openrouter' }, null]);
  expect(t.relay.used('a').usd).toBe(0.1);
  t.relay.setKey('openrouter', null);
  expect((await t.ask(token)).status).toBe(424);
  t.relay.setKey('openrouter', KEY);
  expect(await t.relay.check('openrouter')).toBe('ok');
  expect(t.troubles.length).toBe(4);
});

test('Charge connection failures at the maximum', async () => {
  const t = await setup(() => ok(), { url: () => 'http://127.0.0.1:1' });
  const token = t.relay.issue({ holder: 'a', model: 'openrouter:a', calls: 50, usd: 5 });
  expect((await t.ask(token)).status).toBe(502);
  expect(t.troubles).toEqual([{ kind: 'offline' }]);
  expect(t.relay.used('a').usd).toBeGreaterThan(0.001);
  expect(await t.relay.check('kimi')).toBe('offline');
});

test('Distinguish invalid, unfunded and valid keys', async () => {
  let status = 401, left = 5;
  const t = await setup(() => ({ status, body: { data: { limit_remaining: left } } }));
  expect([await t.relay.check('openrouter'), await t.relay.check('kimi')]).toEqual(['bad', 'bad']);
  status = 200;
  expect([await t.relay.check('openrouter'), await t.relay.check('kimi'), await t.relay.check('glm')]).toEqual(['ok', 'ok', 'bad']);
  left = 0;
  expect(await t.relay.check('openrouter')).toBe('bad');
});

test('Cache balances for a minute and deduct recent spending', async () => {
  let limit: number | null = 5, asked = 0;
  const t = await setup((one) => { if (one.path.endsWith('/key')) { asked++; return { body: { data: { limit_remaining: limit } } }; } return ok(0.5); });
  expect(t.relay.credit()).toBeNull();
  await t.relay.check('openrouter');
  expect(t.relay.credit()).toBe(5);
  await (await t.ask(t.relay.issue({ holder: 'a', model: 'openrouter:a', calls: 5, usd: 9 }))).text();
  await expect.poll(() => t.relay.credit()).toBe(4.5);
  await t.relay.askCredit();
  expect([asked, t.relay.credit()]).toEqual([1, 4.5]);
  t.relay.setKey('openrouter', `${KEY}-2`);
  expect(t.relay.credit()).toBeNull();
  limit = null;
  await t.relay.askCredit();
  expect([asked, t.relay.credit()]).toEqual([2, null]);
});

test('Exclude interrupted estimates from remaining credit', async () => {
  const t = await setup((one) => one.path.endsWith('/key') ? { body: { data: { limit_remaining: 5 } } } : { text: '{', status: 200 });
  await t.relay.check('openrouter');
  await (await t.ask(t.relay.issue({ holder: 'a', model: 'openrouter:a', calls: 5, usd: 9 }))).text();
  expect(t.relay.used('a').usd).toBeGreaterThan(0);
  expect(t.relay.credit()).toBe(5);
});

test('Distinguish actual, estimated and unpriced usage', async () => {
  const t = await setup((one) => ok(one.body.model === 'x/a' ? 0.02 : undefined));
  for (const [holder, model] of [['a', 'openrouter:a'], ['b', 'openai:b'], ['c', 'kimi:c']] as const) await (await t.ask(t.relay.issue({ holder, model, calls: 5, usd: 1 }), model)).text();
  await expect.poll(() => t.relay.spent('c')).not.toBeNull();
  expect(['a', 'b', 'c'].map((h) => t.relay.spent(h)).map((s) => [s?.in, s?.out, s?.usd, s?.about])).toEqual([[5, 2, 0.02, false], [5, 2, 7e-6, true], [5, 2, null, false]]);
});

test('Record streaming costs', async () => {
  const t = await setup(() => ({ text: 'data: {"provider":"CoreWeave","choices":[{"delta":{"content":"OK"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2,"cost":0.02}}\n\ndata: [DONE]\n\n' }));
  const token = t.relay.issue({ holder: 'boss', model: 'openrouter:a', calls: 5, usd: 1 });
  expect(await (await t.ask(token, undefined, { stream: true })).text()).toContain('[DONE]');
  await expect.poll(() => t.relay.used('boss').usd).toBe(0.02);
});

test('Reuse the relay port when available', async () => {
  const t = await setup(() => ok());
  const other = createRelay({ ledger: join(dir, 'port.jsonl'), url: () => '', route: () => undefined });
  expect(await other.listen(t.port)).not.toBe(t.port);
  other.close(false);
  const free = createServer();
  const port = Number(new URL(await listen(free)).port);
  await new Promise((done) => free.close(done));
  const third = createRelay({ ledger: join(dir, 'port3.jsonl'), url: () => '', route: () => undefined });
  expect(await third.listen(port)).toBe(port);
  third.close(false);
});

test('Restore only task tokens and store hashes after a crash', async () => {
  const grants = join(dir, 'grants.json');
  const a = await setup(() => ok(0.001), { grants });
  const task = a.relay.issue({ holder: 't-1', model: 'openrouter:a', calls: 2, usd: 1, keep: true });
  const boss = a.relay.issue({ holder: 'boss/c-1', model: 'openrouter:a', calls: 5, usd: 1 });
  expect((await a.ask(task)).status).toBe(200);
  a.relay.close(true);
  await new Promise((done) => setTimeout(done, 20));
  const text = readFileSync(grants, 'utf8');
  expect(text).not.toContain(task);
  expect(text).not.toContain(KEY);
  const b = await setup(() => ok(0.001), { grants, ledger: a.ledger });
  expect(b.relay.kept()).toEqual(['t-1']);
  expect((await b.ask(task)).status).toBe(200);
  expect(await code(await b.ask(boss))).toBe('bad_token');
  expect(await code(await b.ask(task))).toBe('task_calls_exhausted');
});

test('Revoke persisted tokens and ignore corrupt storage', async () => {
  const grants = join(dir, 'grants2.json');
  const a = await setup(() => ok(0.001), { grants });
  const one = a.relay.issue({ holder: 't-1', model: 'openrouter:a', calls: 5, usd: 1, keep: true });
  const two = a.relay.issue({ holder: 't-2', model: 'openrouter:a', calls: 5, usd: 1, keep: true });
  a.relay.revoke('t-1');
  a.relay.close(true);
  const b = await setup(() => ok(0.001), { grants });
  expect(await code(await b.ask(one))).toBe('bad_token');
  expect((await b.ask(two)).status).toBe(200);
  b.relay.close(false);
  const c = await setup(() => ok(0.001), { grants });
  expect(await code(await c.ask(two))).toBe('bad_token');
  c.relay.close(true);
  writeFileSync(grants, '{"bad');
  expect((await setup(() => ok(0.001), { grants })).relay.kept()).toEqual([]);
});

test('Track unreported usage separately across restarts', async () => {
  let count = 0;
  const t = await setup(() => ++count === 1 ? ok(0.1) : { status: 503 });
  const token = t.relay.issue({ holder: 'a', model: 'openrouter:a', calls: 5, usd: 0.101 });
  await t.ask(token);
  await t.ask(token);
  expect(await code(await t.ask(token))).toBe('task_budget_exhausted');
  const used = t.relay.used('a');
  expect(used).toMatchObject({ calls: 2, estimated: { calls: 1, usd: expect.any(Number) } });
  const b = new Ledger(t.ledger);
  try {
    expect(b.of('a')).toMatchObject({ calls: 2, usd: b.used(), estimated: { calls: 1, usd: expect.closeTo(b.used() - 0.1, 8) } });
  } finally { b.close(); }
});

test('Limit 150 concurrent calls to one reservation on a dollar budget', async () => {
  const sent = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const t = await setup(async () => {
    sent.resolve();
    await release.promise;
    return ok(0.65);
  }, { maxOutput: 16_000, route: () => ({ provider: 'openrouter', upstream: 'x/a', usd: { in: 8, out: 40 } }) });
  const token = t.relay.issue({ holder: 'a', model: 'openrouter:a', calls: 150, usd: 1 });
  const first = t.ask(token);
  await sent.promise;
  try {
    const more = await Promise.all(Array.from({ length: 149 }, () => t.ask(token)));
    expect(more.every(r => r.status === 429)).toBe(true);
    expect(t.seen).toHaveLength(1);
  } finally { release.resolve(); }
  expect((await first).status).toBe(200);
  expect(t.relay.used('a')).toMatchObject({ calls: 1, usd: 0.65 });
}, 20_000);

test('Settle sequential requests before enforcing limits', async () => {
  const t = await setup(() => ok(0.65), { maxOutput: 16_000, route: () => ({ provider: 'openrouter', upstream: 'x/a', usd: { in: 8, out: 40 } }) });
  const token = t.relay.issue({ holder: 'a', model: 'openrouter:a', calls: 150, usd: 1 });
  const status: number[] = [];
  for (let i = 0; i < 5; i++) status.push((await t.ask(token)).status);
  expect(status).toEqual([200, 200, 402, 402, 402]);
  expect(t.relay.used('a')).toMatchObject({ calls: 2, usd: 1.3 });
});

test('Return 429 while reservations exhaust available funds', async () => {
  const t = await setup(() => ({ ...ok(0.0009), wait: 150 }));
  const token = t.relay.issue({ holder: 'a', model: 'openrouter:a', calls: 10, usd: 0.0015 });
  const replies = await Promise.all(Array.from({ length: 4 }, () => t.ask(token)));
  expect(replies.map(r => r.status).sort()).toEqual([200, 429, 429, 429]);
  expect(t.seen).toHaveLength(1);
  expect((await t.ask(token)).status).toBe(200);
  expect((await t.ask(token)).status).toBe(402);
});

test('Estimate takeover interruptions from the last actual call when available', async () => {
  let wait = 0;
  const t = await setup(() => ({ ...ok(0.0001), wait }));
  const token = t.relay.issue({ holder: 'a', model: 'openrouter:a', calls: 50, usd: 1 }), other = t.relay.issue({ holder: 'b', model: 'openrouter:a', calls: 50, usd: 1 });
  expect((await t.ask(token)).status).toBe(200);
  wait = 400;
  const cut = async (mine: string, text: string) => {
    const link = new AbortController();
    const asking = fetch(`http://127.0.0.1:${t.port}/v1/chat/completions`, { method: 'POST', signal: link.signal, headers: { authorization: `Bearer ${mine}` }, body: JSON.stringify({ model: 'openrouter:a', messages: [{ role: 'user', content: text }] }) }).catch(() => null);
    await new Promise((r) => setTimeout(r, 100));
    link.abort();
    await asking;
  };
  await cut(token, 'hi');
  await expect.poll(() => t.relay.used('a').calls).toBe(2);
  await expect.poll(() => (t.logs.at(-1) as { error?: string }).error).toBe('cancelled');
  expect(t.logs.at(-1)).toMatchObject({ estimated: true, error: 'cancelled' });
  expect(t.relay.used('a').usd).toBeCloseTo(0.0002, 8);
  const [once] = t.logs as { in: number; out: number }[];
  expect(t.logs.at(-1)).toMatchObject({ in: once?.in, out: once?.out });
  expect(t.relay.spent('a')).toMatchObject({ in: 2 * (once?.in ?? 0), out: 2 * (once?.out ?? 0), about: true });
  await cut(token, 'hi'.repeat(400));
  await expect.poll(() => t.logs.length).toBe(3);
  const longer = (t.logs.at(-1) as { usd: number }).usd;
  expect(longer).toBeGreaterThan(0.0001);
  expect(longer).toBeLessThan(0.001);
  await cut(other, 'hi');
  await expect.poll(() => t.logs.length).toBe(4);
  expect((t.logs.at(-1) as { usd: number }).usd).toBeGreaterThanOrEqual(0.001);
});
