import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { BackendLink } from '../../src/shell/link.ts';
import { PROTOCOL } from '../../src/contract/index.ts';
import { launch } from '../../src/wire/launch.ts';

vi.mock('node:net', () => ({ connect: vi.fn() }));
vi.mock('../../src/wire/launch.ts', () => ({ launch: vi.fn() }));
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

test.each(['quit with address removed', 'quit with stale address', 'disconnect before quit'])('Handle %s while disconnected', async which => {
  vi.useFakeTimers();
  const data = mkdtempSync(join(tmpdir(), 'dm-link-'));
  const file = join(data, 'backend.json');
  writeFileSync(file, JSON.stringify({ pid: process.pid, protocol: PROTOCOL, port: 1, token: 'fake-backend' }));
  const socket = Object.assign(new EventEmitter(), { setNoDelay() {}, write: vi.fn(), destroy() {} });
  vi.mocked(connect).mockReturnValue(socket as unknown as Socket);
  const link = new BackendLink({ data, script: '', env: {} });
  try {
    socket.emit('data', Buffer.from(JSON.stringify({ hello: { protocol: PROTOCOL, media: null } }) + '\n'));
    const sent = which !== 'disconnect before quit';
    const reply = sent ? link.call('quit', {}) : link.call('ping', {});
    expect(socket.write).toHaveBeenCalledWith(expect.stringContaining(sent ? '"quit"' : '"ping"'));
    if (which !== 'quit with stale address') rmSync(file);
    socket.emit('close');
    await vi.advanceTimersByTimeAsync(150);
    expect(launch).toHaveBeenCalledTimes(sent ? 0 : 1);
    expect(connect).toHaveBeenCalledTimes(which === 'quit with stale address' ? 2 : 1);
    expect(await reply).toEqual(which === 'quit with address removed' ? { ok: true } : { ok: false, why: 'no-link' });
  } finally {
    link.stop();
    rmSync(data, { recursive: true, force: true });
  }
});
