import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, expect, test } from 'vitest';
import { bundled, checkEdition, checkGaps, checkImage, libraries, netNotices, npmNotices, writeNotices } from '../../scripts/notices.ts';

const tmp = mkdtempSync(join(tmpdir(), 'notices-'));
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

test('Ship the project license and notice alongside the dependency inventory', () => {
  mkdirSync(tmp, { recursive: true });
  writeNotices(tmp, 'Dependency inventory');
  for (const name of ['LICENSE', 'NOTICE']) expect(readFileSync(join(tmp, name))).toEqual(readFileSync(name));
  expect(readFileSync(join(tmp, 'THIRD-PARTY-NOTICES'), 'utf8')).toBe('Dependency inventory');
});

test('Count bundled npm modules once across processes', () => {
  const ids = bundled([{ output: [{ type: 'chunk', modules: {
    '\0/home/app/node_modules/react/index.js?commonjs-proxy': { renderedLength: 8 },
    'C:\\app\\node_modules\\react-dom\\client.js': { renderedLength: 1 },
    '/app/src/a.ts': { renderedLength: 29 },
    '/app/node_modules/vite/a.ts': { renderedLength: 0 },
  } }] }], [{ 'main.js': { inputs: {
    '../repo/node_modules/pngjs/lib/png.js': { bytesInOutput: 99 },
    '../repo/node_modules/react/cjs/react.js': { bytesInOutput: 42 },
    '../repo/node_modules/@a/b/node_modules/sub/a.js': { bytesInOutput: 2 },
  } } }]);
  expect(ids).toEqual(['@a/b/node_modules/sub', 'pngjs', 'react', 'react-dom']);
});

test('Match QEMU libraries to their licenses', () => {
  const source = 'abc\nFiles: Abc.dll\nLicense: MIT\nProject: https://example.invalid/\n\n---- abc/LICENSE ----\nlicense text';
  expect(libraries(['abc.dll'], source)).toHaveLength(1);
  expect(() => libraries(['abc.dll', 'extra.dll'], source)).toThrow(/extra.dll/);
  expect(() => libraries(['abc.dll'], source.split('----')[0]!)).toThrow(/abc/);
});

test('Require a license for each network dependency', () => {
  const dir = join(tmp, 'licenses', 'go');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(tmp, 'LICENSE'), 'MIT License');
  writeFileSync(join(tmp, 'licenses/SOURCES.md'), '| Go | go1.2 | BSD-3-Clause | https://go.dev/dl/ |');
  expect(() => netNotices(tmp)).toThrow(/go/);
  writeFileSync(join(dir, 'LICENSE'), 'Go license text');
  expect(netNotices(tmp)).toContain('Go license text');
  mkdirSync(join(tmp, 'licenses', 'unknown'));
  expect(() => netNotices(tmp)).toThrow(/unknown/);
});

test('Require installed Python packages, Debian sources and license texts', () => {
  const sample = { v: 1, version: '20261226-6', errors: [], notices: 'Full license text', python: 3, debian: 6 };
  expect(checkImage(sample)).toContain('Full license text');
  for (const change of [{ notices: '' }, { python: 0 }, { debian: 0 }, { errors: ['Missing license text'] }, { version: '20261226-6-test' }])
    expect(() => checkImage({ ...sample, ...change })).toThrow();
});

test('Reject known license gaps in public builds', () => {
  expect(checkGaps(true)).toEqual([]);
  const pending = [{ name: 'Example', version: '1', issue: 'Missing text', source: 'COPYING' }];
  expect(checkGaps(false, pending).join('\n')).toContain('Missing text');
  expect(() => checkGaps(true, pending)).toThrow(/Public builds/);
  const path = 'native/licenses/image.json.gz', archive = readFileSync(path);
  const checks = JSON.parse(readFileSync('native/licenses/checksums.json', 'utf8'));
  expect(createHash('sha256').update(archive).digest('hex')).toBe(checks[path]);
  const image = JSON.parse(gunzipSync(archive).toString());
  const text = checkImage(image);
  expect(text.match(/https:\/\/snapshot\.debian\.org\/archive\/debian/g)).toHaveLength(image.debian);
  expect(text.match(/^(agent|ctl)-site {2}/gm)).toHaveLength(image.python);
  expect(text).toContain('NOCA v0.0.2');
  expect(text).toContain('fonts-noto-cjk');
  expect(text).toContain('https://snapshot.debian.org/package/linux/');
  expect(() => checkEdition(image.version + '-other')).toThrow(/inventory covers image/);
  expect(image.errors).toEqual([]);
  expect(text).not.toMatch(/^(agent|ctl)-site {2}(browser-use-sdk|pymsgbox|playwright) /im);
  for (const error of ['browser-use-sdk@3.12.1 Missing license text', 'browser-use-sdk@3.12.2 Missing license text', 'browser-use-sdk@3.12.1 Missing license notice', 'pymsgbox@2.0.1 Missing license text'])
    expect(() => checkImage({ ...image, errors: [error] })).toThrow(/Incomplete image notices/);
});

test('Match shipped libraries exactly to upstream records', () => {
  const dlls = Object.keys(JSON.parse(readFileSync('native/qemu.json', 'utf8')).files).filter(f => f.endsWith('.dll'));
  const source = readFileSync('native/licenses/qemu-libraries.txt', 'utf8');
  expect(libraries(dlls, source).length).toBeGreaterThan(0);
  expect(() => libraries(dlls.slice(1), source)).toThrow();
});

test('Require licenses for three pinned Pi modules', () => {
  const text = npmNotices(['@earendil-works/pi-agent-core', '@earendil-works/pi-ai', '@earendil-works/pi-schema', 'marked']);
  expect(text).toContain('Copyright (c) 2026 Earendil Inc.');
  expect(text).toContain('marked 18.4.4');
  expect(() => npmNotices(['@earendil-works/pi-unknown'])).toThrow();
});
