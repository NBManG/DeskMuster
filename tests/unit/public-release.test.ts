import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { checksums } from '../../scripts/release.ts';
import { releases } from '../../src/contract/release.ts';
import { childEnvironment } from '../../src/wire/launch.ts';
import { reason } from '../../src/keeper/reason.ts';
import { asset, configure } from '../../src/updates/manifest.ts';

test('the public feed pins the signing key and the running release', () => {
  const feed = { ...configure(releases, readFileSync('native/release-public.pem', 'utf8'), '0.2.0'), github: true };
  expect(new URL(asset(feed, '0.2.0.json'), feed.url).href).toBe('https://github.com/NBManG/DeskMuster/releases/download/v0.2.0/0.2.0.json');
  expect(new URL(asset(feed, 'latest.json'), feed.url).href).toBe('https://github.com/NBManG/DeskMuster/releases/latest/download/latest.json');
  expect(() => asset(feed, 'image', '../other')).toThrow();
});

test('the checksum list includes the installer and both manifests in filename order', async () => {
  const path = mkdtempSync(join(tmpdir(), 'dm-checksums-'));
  try {
    const names = ['0.2.0.json', 'DeskMuster-0.2.0-setup.exe', 'latest.json'];
    for (const name of names) writeFileSync(join(path, name), name);
    await checksums(path);
    expect(readFileSync(join(path, 'SHA256SUMS'), 'utf8')).toBe(names.map(name =>
      createHash('sha256').update(name).digest('hex') + '  ' + name + '\n').join(''));
  } finally { rmSync(path, { recursive: true, force: true }); }
});

test.each(['invalid accelerator whpx', 'WHPX is not available', 'WHPX not supported', 'failed to initialize whpx: No space left on device'])(
  'explain how to enable virtualization for %s', message => {
    expect(reason(message)).toBe('no-virtualization');
    expect(reason('No space left on device')).toBe('no-disk');
  });

test('Only pass explicit workspace and helper paths to released services', () => {
  const inherited = {
    Path: 'system', Node_Options: 'unused', DESKMUSTER_IMAGES: 'shared', deskmuster_places: 'slots',
    DeskMuster_Qemu: 'test', DESKMUSTER_PACK: 'pack', DESKMUSTER_SUPERVISE: '1', DESKMUSTER_FUTURE_FLAG: '1',
  };
  const paths = { DESKMUSTER_DATA: 'workspace', DESKMUSTER_QEMU: 'bundled', DESKMUSTER_NET: 'net' };
  expect(childEnvironment(inherited, paths, true)).toEqual({ Path: 'system', ...paths, ELECTRON_RUN_AS_NODE: '1' });
  expect(childEnvironment(inherited, paths, false)).toMatchObject({ DESKMUSTER_IMAGES: 'shared', deskmuster_places: 'slots' });
  expect(childEnvironment(inherited, paths, false)).not.toHaveProperty('Node_Options');
});
