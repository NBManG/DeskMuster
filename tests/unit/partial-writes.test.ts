import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createHands } from '../../src/backend/hands/client.ts';
import { Ledger } from '../../src/backend/relay/ledger.ts';
import { createRelay } from '../../src/backend/relay/relay.ts';

let short = false;
let fail = '';
let windows = true;
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>();
  return { ...fs, ftruncateSync(fd: number, n: number) {
    if (windows) throw Object.assign(new Error('opened for append'), { code: 'EPERM' });
    fs.ftruncateSync(fd, n);
  }, writeSync(fd: number, line: string) {
    if (fail && line.startsWith(fail)) {
      fail = '';
      fs.writeSync(fd, line.slice(0, 5));
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    }
    if (!short || !line.startsWith('{"reserve"')) return fs.writeSync(fd, line);
    short = false;
    return fs.writeSync(fd, line.slice(0, 5));
  } };
});
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, async open(...args: Parameters<typeof fs.open>) {
    const fd = await fs.open(...args);
    if (args[1] === 'wx') {
      const write = fd.write.bind(fd);
      Object.assign(fd, { write: (bytes: Uint8Array) => write(bytes.subarray(0, 3)) });
    }
    return fd;
  } };
});

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'partial write-')); });
afterEach(() => { short = false; fail = ''; windows = true; vi.unstubAllGlobals(); rmSync(dir, { recursive: true, force: true }); });

test('Reject partial three-byte result writes', async () => {
  const full = 'A complete report';
  const path = join(dir, 'Report.txt');
  const hash = createHash('sha256').update(full).digest('hex');
  vi.stubGlobal('fetch', async () => new Response(full, { headers: { 'x-sha256': hash } }));
  await createHands().fetch({ url: 'http://fake', token: 'fake' }, 'Report.txt', path);
  expect(readFileSync(path, 'utf8')).toBe(full);
});

test('Recover reservations after partial writes and crashes', () => {
  const path = join(dir, 'ledger');
  const first = new Ledger(path);
  short = true;
  try { first.reserve('r1', 1, 'task'); } finally { first.close(); }
  const next = new Ledger(path);
  try { expect(next.of('task')).toMatchObject({ calls: 1, usd: 1 }); } finally { next.close(); }
});

test('Read settlements following partial reservations', () => {
  const path = join(dir, 'ledger');
  const first = new Ledger(path);
  short = true;
  try { first.reserve('r1', 1, 'task'); first.settle('r1', 0.4, {}); } finally { first.close(); }
  const next = new Ledger(path);
  try { expect(next.used()).toBe(0.4); } finally { next.close(); }
});

test('Charge the reservation on settlement failure', () => {
  const ledger = new Ledger(join(dir, 'ledger'));
  try {
    ledger.reserve('r1', 0.9, 'task');
    fail = '{"settle"';
    expect(() => ledger.settle('r1', 0.8, {})).toThrow();
    expect(ledger.spent('task')).toBe(0.9);
    expect(ledger.of('task')).toMatchObject({ calls: 1, usd: 0.9 });
  } finally { ledger.close(); }
});

test.each([true, false])('Isolate failed relay writes under Windows append limits %s', async restricted => {
  windows = restricted;
  const relay = createRelay({ ledger: join(dir, 'ledger'), url: () => 'http://fake',
    route: () => ({ provider: 'openrouter', upstream: 'a', usd: { in: 8, out: 40 } }) });
  const send = fetch;
  let sent = 0;
  vi.stubGlobal('fetch', (url: string) => { if (url.endsWith('/chat/completions')) sent++; return Response.json({ usage: { cost: 0.001 } }); });
  try {
    const port = await relay.listen(null);
    relay.setKey('openrouter', 'fake');
    const token = relay.issue({ holder: 'a', model: 'a', calls: 10, usd: 1 });
    fail = '{"reserve"';
    const status: number[] = [];
    for (let i = 0; i < 8; i++) {
      const result = await send(`http://127.0.0.1:${port}/v1/chat/completions`, {
        method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ model: 'a', messages: [] }),
      });
      status.push(result.status);
    }
    expect(status).toEqual([507, 200, 200, 200, 200, 200, 200, 200]);
    expect(sent).toBe(7);
  } finally { relay.close(false); }
});

test('Recover valid entries around a failed write', () => {
  const path = join(dir, 'ledger');
  const ledger = new Ledger(path);
  try {
    ledger.reserve('r0', 1, 'task');
    ledger.settle('r0', 0.1, {});
    fail = '{"reserve"';
    expect(() => ledger.reserve('r1', 1, 'task')).toThrow();
    ledger.reserve('r2', 1, 'task');
    ledger.settle('r2', 0.4, {});
  } finally { ledger.close(); }
  const log = vi.fn();
  const next = new Ledger(path, undefined, log);
  try {
    expect(log).not.toHaveBeenCalled();
    expect(next.of('task')).toMatchObject({ calls: 2, usd: 0.5 });
  } finally { next.close(); }
});
