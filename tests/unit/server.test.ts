import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { connect, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { PROTOCOL, type Address } from '../../src/contract/index.ts';
import { DemoBackend } from '../../src/backend/demo/demo.ts';
import { serve } from '../../src/backend/server.ts';

let server: Server, at: Address, data: string;
beforeEach(async () => {
  data = mkdtempSync(join(tmpdir(), 'dm-unit-'));
  server = await serve(new DemoBackend({ data, media: 'media/demo', scene: 'run', speed: 0 }), data, () => {});
  at = JSON.parse(readFileSync(join(data, 'backend.json'), 'utf8')) as Address;
});
afterEach(() => { server.close(); });

const talk = (...lines: string[]) => new Promise<{ heard: string; closed: boolean }>((done) => {
  const socket = connect(at.port, '127.0.0.1');
  let heard = '', closed = false;
  socket.setEncoding('utf8').on('data', (d: string) => { heard += d; }).on('error', () => {}).on('close', () => { closed = true; done({ heard, closed }); });
  socket.on('connect', () => { for (const l of lines) socket.write(l + '\n'); });
  setTimeout(() => { if (!closed) { done({ heard, closed }); socket.destroy(); } }, 300);
});
const hello = (token = at.token, protocol = PROTOCOL) => JSON.stringify({ hello: { protocol, token } });

test('Listen locally and restrict access to the token file', () => {
  expect(server.address()).toMatchObject({ address: '127.0.0.1' });
  if (process.platform !== 'win32') expect(statSync(join(data, 'backend.json')).mode & 0o077).toBe(0);
});

test.each([
  ['wrong token', () => hello('0'.repeat(64))], ['wrong version', () => hello(at.token, 999)], ['non-string token', () => JSON.stringify({ hello: { protocol: PROTOCOL, token: 1 } })],
  ['web request', () => 'GET / HTTP/1.1'], ['command before login', () => JSON.stringify({ id: 1, call: 'cancel', args: { task: 'plan' } })],
])('Disconnect without sending data for %s', async (_name, line) => {
  expect(await talk(line())).toEqual({ heard: '', closed: true });
});

test('Reply once per usage query and ignore invalid computer IDs', async () => {
  const { heard } = await talk(hello(), JSON.stringify({ id: 1, call: 'usage', args: { computer: null } }), JSON.stringify({ id: 2, call: 'usage', args: { computer: { a: 1 } } }));
  const said = heard.trim().split('\n').map((l) => JSON.parse(l) as { id?: number; reply?: { ok: boolean; usage: { days: unknown[]; load: { machines: unknown[] } } } });
  for (const id of [1, 2]) { const got = said.find((s) => s.id === id)?.reply; expect(got?.ok).toBe(true); expect(got?.usage.days).toHaveLength(7); expect(got?.usage.load.machines).toHaveLength(3); }
});

test('Fetch ledger and local usage independently', async () => {
  const { heard } = await talk(hello(), ...['days', 'load'].map((part, id) => JSON.stringify({ id, call: 'usage', args: { computer: null, part } })));
  const said = heard.trim().split('\n').map((line) => JSON.parse(line));
  expect(said.find(s => s.id === 0)?.reply.usage).toMatchObject({ days: expect.any(Array), load: null });
  expect(said.find(s => s.id === 1)?.reply.usage).toMatchObject({ days: [], load: { machines: expect.any(Array) } });
});

test('Return full state after authentication and reject unknown operations', async () => {
  const { heard } = await talk(hello(), JSON.stringify({ id: 7, call: 'constructor', args: {} }), JSON.stringify({ id: 8, call: 'cancel', args: { task: 'missing' } }));
  const said = heard.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
  expect(said[0]).toHaveProperty('hello');
  expect(said[1]).toHaveProperty('update.tasks');
  expect(said.find((s) => s.id === 7)).toMatchObject({ reply: { ok: false } });
  expect(said.find((s) => s.id === 8)).toMatchObject({ reply: { ok: false, why: 'not-found' } });
});
