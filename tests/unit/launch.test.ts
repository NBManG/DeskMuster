import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { launch } from '../../src/wire/launch.ts';

vi.mock('node:child_process', () => ({ spawn: vi.fn(() => Object.assign(new EventEmitter(), { unref() {} })) }));

test.each(['backend', 'keeper'])('Start even if the %s log cannot open', (which) => {
  const dir = mkdtempSync(join(tmpdir(), 'test logs-')), path = join(dir, which + '.log');
  try {
    mkdirSync(path);
    launch(which + '.mjs', path, {});
    expect(spawn).toHaveBeenCalledWith(process.execPath, [which + '.mjs', '--launch'], expect.objectContaining({ stdio: ['ignore', 'ignore', 'ignore'] }));
  } finally { rmSync(dir, { force: true, recursive: true }); }
});
