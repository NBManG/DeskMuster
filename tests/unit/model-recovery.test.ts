import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { fakeParts } from '../../src/backend/fake/index.ts';
import { Book } from '../../src/backend/real/book.ts';
import { modelInfo } from '../../src/backend/models.ts';
import { createRelay } from '../../src/backend/relay/relay.ts';
import type { Role } from '../../src/contract/index.ts';
import * as fake from '../fake/model.ts';
import { KEY, Rig } from '../fake/start.ts';

let rig: Rig;
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllGlobals(); await rig?.end(); });

async function retire(...roles: Role[]) {
  await rig.crash();
  const book = new Book(join(rig.dir, 'data'));
  for (const role of roles) book.state.models[role] = 'openrouter:retired-model';
  book.save();
  book.close();
}

test.each(['boss', 'hands', 'both'] as const)('Wait for a replacement for retired model %s', async which => {
  rig = await Rig.make(1);
  const roles = (['boss', 'hands'] as const).filter(role => which === 'both' || which === role);
  await retire(...roles);
  rig.open();
  await rig.tell('Draft a notice.');
  const state = rig.b.state;
  expect(state.trouble).toEqual({ kind: 'model', role: roles[0] });
  await rig.key();
  for (const role of roles) {
    expect(state.models[role]).toBe('openrouter:retired-model');
    expect(state.trouble).toEqual({ kind: 'model', role });
    expect(state.thinking).toBe(false);
    expect(rig.w.asked).toHaveLength(0);
    expect((await rig.b.call('setModel', { role, model: state.choices[role][0]!.id })).ok).toBe(true);
  }
  expect(state.trouble).toBeNull();
  await rig.until(rig.is('Notice', 'done'));
  expect(rig.w.log.filter(l => l.startsWith('start '))).toHaveLength(1);
});

async function working() {
  rig = await Rig.make(1);
  rig.w.speed = 120;
  const task = await rig.add('Draft a notice.', 'Notice');
  await rig.until(() => task.steps.some(s => s.state === 'done'));
  rig.w.speed = 0;
  return task;
}

test('Pause active computers until a new captain model is selected', async () => {
  const task = await working();
  await retire('boss');
  rig.open();
  await rig.until(() => rig.w.log.includes(`pause ${task.id}-1`));
  rig.w.speed = 15;
  await rig.b.call('setModel', { role: 'boss', model: rig.b.state.choices.boss[0]!.id });
  await rig.until(rig.is('Notice', 'done'));
  expect(rig.w.log.filter(l => l.startsWith('start '))).toHaveLength(1);
});

test('Withhold tokens for retired models without retrying tasks', async () => {
  const task = await working();
  await retire('hands');
  const vm = rig.w.machines.get(task.computer!)!;
  vm.job!.state = 'needs-token';
  rig.open();
  await rig.until(() => rig.is('Notice', 'asking')() || rig.w.log.includes('renew'));
  expect(rig.w.log).not.toContain('renew');
  expect(rig.task('Notice')?.question?.text).toContain('model this task was using');
  await rig.b.call('setModel', { role: 'hands', model: rig.b.state.choices.hands[0]!.id });
  await rig.crash();
  const { hands } = fakeParts(rig.w.url);
  const check = vi.spyOn(hands, 'now'), renew = vi.spyOn(hands, 'renew');
  rig.more = { hands };
  rig.open();
  await rig.until(() => check.mock.calls.length > 0);
  await check.mock.results[0]!.value;
  await new Promise(ok => setImmediate(ok));
  expect(renew.mock.calls.length).toBe(0);
  expect(rig.is('Notice', 'asking')()).toBe(true);
  rig.w.speed = 15;
  await rig.b.call('retry', { task: task.id });
  await rig.until(rig.is('Notice', 'done'));
  expect(rig.w.log.filter(l => l.startsWith('start '))).toHaveLength(2);
});

test('Confirm prior submissions after replacing a failed model', async () => {
  rig = await Rig.make(1);
  rig.w.speed = 120;
  const task = await rig.add('Register my car for parking.', 'Parking');
  await rig.until(() => rig.task('Parking')?.line === 'Save receipt');
  rig.w.speed = 0;
  await retire('hands');
  const vm = rig.w.machines.get(task.computer!)!;
  vm.job!.state = 'failed';
  vm.events.push({ type: 'state', state: 'failed', why: 'model', detail: 'model_http_403', job: vm.job!.order.id, seq: ++vm.seq, at: Date.now() });
  rig.open();
  await rig.until(rig.is('Parking', 'asking'));
  await rig.b.call('setModel', { role: 'hands', model: rig.b.state.choices.hands[0]!.id });
  expect(rig.task('Parking')?.question?.kind).toBe('again');
  expect(rig.task('Parking')?.question?.text).toContain('The AI may already have done this: Parking registration');
  expect(rig.w.log.filter(l => l.startsWith('start '))).toHaveLength(1);
});

test('Preserve working credentials during offline validation', async () => {
  rig = await Rig.make();
  await rig.key();
  await rig.until(() => rig.w.secrets.has('openrouter'));
  rig.w.provider = 'offline';
  await rig.b.call('setKey', { provider: 'openrouter', key: 'not-a-real-test-value' });
  await rig.until(() => rig.b.state.trouble?.kind === 'offline');
  const { state: marked, key: shown } = rig.b.state.providers[0]!;
  expect([marked, shown, rig.b.state.headline?.text]).toEqual(['ok', 'sk-or-v1-…demo', expect.stringContaining('can’t check')]);
  rig.w.provider = 'ok';
  await rig.b.call('checkAgain', {});
  expect({ retained: rig.w.secrets.get('openrouter') === KEY, marked, trouble: rig.b.state.trouble?.kind })
    .toMatchObject({ retained: true });
});

test('Validate pending keys on reconnection and report invalid credentials', async () => {
  rig = await Rig.make();
  rig.w.provider = 'offline';
  await rig.b.call('setKey', { provider: 'openrouter', key: KEY });
  await rig.until(() => rig.b.state.trouble?.kind === 'offline');
  expect(rig.b.state.providers[0]!.state).toBe('checking');
  rig.w.provider = 'bad';
  await rig.b.call('checkAgain', {});
  expect([rig.b.state.trouble, rig.b.state.providers[0]!.state]).toEqual([{ kind: 'key', provider: 'openrouter' }, 'bad']);
  rig.w.provider = 'ok';
  await rig.key();
  await rig.until(() => rig.b.state.trouble === null);
});
test('Keep working credentials after a failed replacement', async () => {
  rig = await Rig.make(1);
  await rig.b.call('setKey', { provider: 'openrouter', key: 'sk-or-v1-test-bad-demo' });
  await rig.until(() => !!rig.b.state.headline?.text.includes('still using the old one'));
  expect(rig.b.state.providers[0]).toMatchObject({ state: 'ok', key: 'sk-or-v1-…demo' });
  await rig.tell('Thanks');
  await rig.until(() => rig.b.state.headline?.text === 'You’re welcome.');
});

test('Retry credential reads after restart', async () => {
  rig = await Rig.make(1);
  await rig.crash();
  const { secrets } = fakeParts(rig.w.url);
  const get = vi.spyOn(secrets, 'get').mockRejectedValueOnce(new Error('read failed'));
  rig.more = { secrets };
  rig.open();
  await rig.until(() => rig.b.state.computers[0]!.screen !== null || get.mock.calls.length >= 2);
  await new Promise(ok => setTimeout(ok, 100));
  expect(rig.w.secrets.has('openrouter')).toBe(true);
  expect([get.mock.calls.length, rig.b.state.providers[0]!.state]).toEqual([2, 'ok']);
});

test('Avoid silent account changes after failed writes', async () => {
  rig = await Rig.make(1);
  await rig.crash();
  const { secrets } = fakeParts(rig.w.url);
  const set = vi.spyOn(secrets, 'set').mockRejectedValueOnce(new Error('write failed'));
  set.mockRejectedValueOnce(new Error('write failed')).mockRejectedValueOnce(new Error('write failed')).mockRejectedValueOnce(new Error('write failed'));
  rig.more = { secrets };
  rig.open();
  await rig.b.call('setKey', { provider: 'openrouter', key: 'new-test-good-value' });
  await rig.until(() => !!rig.b.state.headline?.text.includes('couldn’t be saved'));
  const p = rig.b.state.providers[0]!;
  const saved = p.state === 'ok';
  await rig.crash();
  rig.open();
  await rig.until(() => !!rig.b.state.headline?.text.includes('can’t read your saved key'));
  expect({ saved, changed: p.key !== rig.b.state.providers[0]!.key })
    .not.toEqual({ saved: true, changed: true });
});

test('Avoid trial fallback during temporary credential failures', async () => {
  rig = await Rig.make(1);
  await rig.crash();
  const { secrets, relay } = fakeParts(rig.w.url);
  const borrowed = 'test-good-borrowed';
  vi.spyOn(secrets, 'get').mockRejectedValue(new Error('temporarily unavailable'));
  const set = vi.spyOn(relay, 'setKey');
  rig.more = { secrets, relay, borrow: async () => borrowed };
  rig.open();
  await rig.tell('Draft a notice.');
  await rig.until(() => rig.b.state.trouble !== null);
  await new Promise(ok => setTimeout(ok, 100));
  expect(rig.w.secrets.get('openrouter') === KEY).toBe(true);
  expect([set.mock.calls.some(([, key]) => key === borrowed), rig.w.asked.length > 0]).not.toEqual([true, true]);
  expect(rig.b.state.trouble).toEqual({ kind: 'key', provider: 'openrouter' });
  vi.mocked(secrets.get).mockRestore();
  await rig.b.call('checkAgain', {});
  await rig.until(() => rig.w.asked.length > 0);
});

async function withRelay(status: number, response = {}) {
  rig = await Rig.make();
  await rig.crash();
  const relay = createRelay({ ledger: join(rig.dir, 'ledger'), url: () => rig.w.url, route: modelInfo });
  vi.spyOn(relay, 'probeModel').mockResolvedValue('pixels');
  const raw = fetch;
  let calls = 0;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url === rig.w.url + '/key') return Response.json({ data: {} });
    if (url === rig.w.url + '/chat/completions') { calls++; return Response.json(response, { status }); }
    return raw(url, init);
  });
  rig.more = { relay, pace: 500 };
  rig.open();
  await rig.key();
  return () => calls;
}

test('Send a simple request with GPT-6.3 Astra as captain', async () => {
  const calls = await withRelay(200);
  const model = rig.b.state.choices.boss.find(m => m.name === 'GPT-6.3 Astra')!.id;
  expect(await rig.b.call('setModel', { role: 'boss', model })).toEqual({ ok: true });
  await rig.tell('Draft a notice.');
  await rig.until(() => !!calls() || !!rig.b.state.headline?.text.includes('couldn’t understand'));
  expect([calls(), rig.b.state.headline?.text]).not.toEqual([0, expect.stringContaining('couldn’t understand')]);
});

for (const name of ['GPT-6.3 Astra', 'Claude Opus 5.6']) test(`Run planning, review and forty worker calls with ${name}`, async () => {
  rig = await Rig.make();
  await rig.crash();
  const relay = createRelay({ ledger: join(rig.dir, 'ledger'), url: () => rig.w.url, route: modelInfo, log: () => {} });
  vi.spyOn(relay, 'probeModel').mockResolvedValue('pixels');
  let cost = 0.02;
  vi.stubGlobal('fetch', ((raw) => async (url: string, init: RequestInit) => {
    if (url === rig.w.url + '/key') return Response.json({ data: {} });
    if (url === rig.w.url + '/chat/completions') return Response.json({ ...fake.answer(JSON.parse(String(init.body))) as object, usage: { cost } });
    return raw(url, init);
  })(fetch));
  let port = 0;
  const { listen } = relay;
  relay.listen = async (at) => port = await listen(at);
  rig.more = { relay };
  rig.open();
  await rig.key();
  const model = rig.b.state.choices.boss.find((m) => m.name === name)!.id;
  for (const role of ['boss', 'hands'] as const) expect(await rig.b.call('setModel', { role, model })).toEqual({ ok: true });
  await rig.b.call('createComputers', { name: 'Office 1', flag: 'teal', count: 1, spec: { cores: 2, memory: 4, disk: 40, apps: [] }, image: null });
  await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(rig.is('Draft A', 'done'));
  const token = relay.issue({ holder: 't-900', model, calls: 150, usd: 1 });
  const ask = async () => (await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: modelInfo(model)!.upstream, messages: [{ role: 'user', content: 'Take a look' }], tools: [{ type: 'function', function: { name: 'look' } }] }) })).status;
  for (let k = 0; k < 40; k++) expect(await ask()).toBe(200);
  cost = 0.15;
  expect([await ask(), await ask(), await ask()]).toEqual([200, 200, 402]);
  expect(relay.used('t-900')).toMatchObject({ calls: 42, over: 'usd' });
});
