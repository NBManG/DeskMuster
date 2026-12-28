// electron-builder runs afterPack once the Windows files are in place.
import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const folder = 'native/licenses';
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
function read(path: string): string {
  const s = readFileSync(path, 'utf8');
  if (!s.trim()) throw new Error(path);
  return s;
}

type Gap = { name: string; version: string; issue: string; source: string; missing?: string };
function gaps(): Gap[] {
  return JSON.parse(read(join(folder, 'gaps.json')));
}

export function checkGaps(publicBuild = process.env.DESKMUSTER_PUBLIC === '1', list = gaps()) {
  if (publicBuild && list.length) throw new Error('Public builds require an empty native/licenses/gaps.json');
  return list.map(({ name, version, issue, source }) => {
    if (!name || !version || !issue || !source) throw new Error('native/licenses/gaps.json');
    return [name + ' ' + version, issue, source].join('\n');
  });
}

// Count only modules that contributed bytes. Keep nested package paths as they appear in the lockfile.
type Ui = { output: { type: string; modules?: Record<string, { renderedLength: number }> }[] };
type Output = Record<string, { inputs: Record<string, { bytesInOutput: number }> }>;
export function bundled(ui: Ui[], scripts: Output[]): string[] {
  const result = new Set<string>();
  function add(id: string) {
    const parts = ('/' + id.replaceAll('\\', '/')).split('/node_modules/');
    if (parts.length === 1) return;
    const path = parts.slice(1).map(p => p.split('/').slice(0, p.startsWith('@') ? 2 : 1).join('/'));
    result.add(path.join('/node_modules/'));
  }
  for (const { output } of ui) for (const item of output) {
    if (item.type === 'chunk') for (const [id, m] of Object.entries(item.modules!)) if (m.renderedLength) add(id);
  }
  for (const out of scripts) for (const { inputs } of Object.values(out)) {
    for (const [id, m] of Object.entries(inputs)) if (m.bytesInOutput) add(id);
  }
  return [...result].sort();
}

export function npmNotices(ids: string[] = JSON.parse(read('out/bundled.json'))) {
  if (!ids.length) throw new Error('out/bundled.json');
  const lock = JSON.parse(read('package-lock.json')).packages;
  const entries = [...ids, 'lucide-static', 'electron-builder'].map(id => {
    const dir = 'node_modules/' + id, pkg = JSON.parse(read(join(dir, 'package.json')));
    const ref = lock[dir];
    const files = readdirSync(dir).filter(f => /^(licen[sc]e|copying|notice|copyright|patents)([.-]|$)/i.test(f));
    if (!ref?.resolved || !pkg.license || ref.version !== pkg.version) throw new Error(dir);
    // These three tarballs omit the MIT license. Check our copy against the installed version.
    if (['@earendil-works/pi-agent-core', '@earendil-works/pi-ai', '@earendil-works/pi-schema'].includes(id)) {
      const license = read(join(folder, 'pi.txt'));
      if (pkg.license !== 'MIT' || !license.split('\n')[0]?.endsWith(' ' + pkg.version)) throw new Error(id);
      return [pkg.name, pkg.version, pkg.license, ref.resolved].join(' ') + '\n' + license;
    }
    if (!files.some(f => /^(licen[sc]e|copying)/i.test(f))) throw new Error(dir);
    if (id === 'lucide-static' && read('src/ui/lucide-LICENSE.txt') !== read(join(dir, 'LICENSE'))) throw new Error(id);
    return [[pkg.name, pkg.version, pkg.license, ref.resolved].join(' '), ...files.map(f => read(join(dir, f)))].join('\n');
  });
  return entries.join('\n\n');
}

export function libraries(files: string[], body: string) {
  const parts = [...body.matchAll(/^([^\n]+)\nFiles: (.+)\nLicense: (.+)\nProject: (.+)$/gm)];
  const names = new Set<string>();
  for (const [i, part] of parts.entries()) {
    const text = body.slice(part.index + part[0].length, parts[i + 1]?.index).trim();
    if (!/^(---- .+ ----\n\S|The text is the same as |The package holds no separate text)/.test(text)) throw new Error(part[1]);
    for (const name of part[2]!.split(', ')) names.add(name.toLowerCase());
  }
  for (const name of files) if (!names.delete(name.toLowerCase())) throw new Error(name);
  if (names.size) throw new Error([...names].join(', '));
  return parts;
}

function qemuNotices(dir: string) {
  const qemu = JSON.parse(read('native/qemu.json'));
  const inputs = JSON.parse(read('scripts/qemu/inputs.json'));
  if (qemu.from !== inputs.qemu.url || qemu.sha256 !== inputs.qemu.sha256) throw new Error('QEMU source mismatch');
  if (gaps().some(g => g.name.startsWith('QEMU ') && g.version !== qemu.version)) throw new Error('Review licenses for the new QEMU version');
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(f => f.isFile())
    .map(f => join(f.parentPath, f.name).slice(dir.length + 1).replaceAll('\\', '/')).sort();
  const sums = files.filter(f => f !== 'LICENSES-libraries.txt').map(f => {
    const digest = sha(join(dir, f));
    if (qemu.files[f] !== digest) throw new Error(f);
    return f + '  ' + digest;
  });
  if (sums.length !== Object.keys(qemu.files).length) throw new Error('Missing QEMU files');
  const source = read(join(dir, 'LICENSES-libraries.txt'));
  if (source !== read(join(folder, 'qemu-libraries.txt'))) throw new Error('LICENSES-libraries.txt');
  libraries(files.filter(f => /\.dll$/i.test(f)), source);
  return [
    'QEMU for Windows ' + qemu.version + '  GPL-2.0  Source: ' + qemu.from + '  SHA-256 ' + qemu.sha256,
    'Build instructions: docs/qemu-build.md. Patches and dependency versions: scripts/qemu/.',
    'The hashes below identify the files shipped with DeskMuster.',
    ...sums, read(join(dir, 'COPYING')), read(join(dir, 'COPYING.LIB')), source,
  ].join('\n');
}

export function netNotices(dir: string) {
  const src = join(dir, 'licenses'), list = read(join(src, 'SOURCES.md'));
  const names = new Set(readdirSync(src).filter(n => n !== 'SOURCES.md'));
  const rows = [...list.matchAll(/^\| ([^\s|]+) \| ([^\s|]+) \| ([^|]+) \| (https:\/\/\S+) \|\r?$/gm)];
  if (!rows.length) throw new Error('SOURCES.md');
  const texts = rows.map(row => {
    const key = row[1] === 'Go' ? 'go' : row[1]!.replaceAll('/', '_');
    if (!names.delete(key)) throw new Error(key);
    const files = readdirSync(join(src, key));
    if (!files.includes('LICENSE')) throw new Error(key);
    return [row[0], ...files.map(f => read(join(src, key, f)))].join('\n');
  });
  if (names.size) throw new Error([...names].join(', '));
  return ['quicksand-net 0.1.1 MIT https://github.com/microsoft/quicksand/releases/tag/quicksand-net/v0.1.1',
    read(join(dir, 'LICENSE')), ...texts].join('\n\n');
}

type Image = { v: number; version: string; python: number; debian: number; notices: string; errors: string[] };
function inventory(): Image {
  return JSON.parse(gunzipSync(readFileSync(join(folder, 'image.json.gz'))).toString());
}

// The release step selects an image after the installer has been built.
export function checkEdition(version: string) {
  checkGaps();
  const recorded = inventory().version;
  if (version !== recorded) throw new Error('License inventory covers image ' + recorded + ', selected ' + version);
}

export function checkImage(image: Image) {
  const known = new Set(gaps().filter(g => g.missing).map(g => g.name.toLowerCase() + '@' + g.version + ' ' + g.missing));
  if (image.v !== 1 || !image.notices.trim() || !image.version || image.version.endsWith('-test')
    || !(image.python > 0 && image.debian > 0) || image.errors.some(s => !known.has(s))) throw new Error('Incomplete image notices: ' + image.errors.join(', '));
  return 'Debian 13  ' + image.version + '\n' + image.notices;
}

// Record new hashes only after reviewing the upstream files.
function checksums(app: string) {
  const sums: Record<string, string> = {};
  for (const dir of [folder, 'src/ui/fonts', 'resources/net']) {
    const root = dir.startsWith('resources/') ? join(app, dir) : dir;
    for (const f of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!f.isFile()) continue;
      const file = join(f.parentPath, f.name), name = dir + '/' + file.slice(root.length + 1).replaceAll('\\', '/');
      if (name !== folder + '/checksums.json' && name !== folder + '/gaps.json') sums[name] = sha(file);
    }
  }
  for (const name of ['LICENSE.electron.txt', 'LICENSES.chromium.html']) sums[name] = sha(join(app, name));
  return sums;
}

if (process.argv[1] === import.meta.filename && process.argv[2] === '--record' && process.argv[3]) {
  writeFileSync(join(folder, 'checksums.json'), JSON.stringify(checksums(process.argv[3]), null, 2) + '\n');
}

export function notices(app: string) {
  const warnings = checkGaps(), res = join(app, 'resources');
  const checks: Record<string, string> = JSON.parse(read(join(folder, 'checksums.json'))), actual = checksums(app);
  for (const name of Object.keys({ ...checks, ...actual })) if (checks[name] !== actual[name]) throw new Error(name);
  const image = checkImage(inventory());
  const pkg = JSON.parse(read('package.json')), electron = pkg.devDependencies.electron;
  const chromium = JSON.parse(read('node_modules/electron-to-chromium/full-versions.json'))[electron];
  if (!chromium || electron !== JSON.parse(read('node_modules/electron/package.json')).version) throw new Error('Electron / Chromium');
  const fonts = readdirSync('src/ui/fonts').filter(f => f !== 'OFL.txt').map(name => {
    if (!/^IBMPlexSansSC-.+\.woff2$/.test(name)) throw new Error(name);
    const buf = readFileSync(join('src/ui/fonts', name));
    return name + ' ' + buf.readUInt16BE(24) + '.' + buf.readUInt16BE(26);
  });
  if (!fonts.length) throw new Error('fonts');
  const natives = ['screen', 'load'].map(name => {
    const hash = sha(join(res, `app.asar.unpacked/dist/native/${name}.node`));
    if (hash !== sha(`native/${name}.node`)) throw new Error(`${name}.node`);
    return `${name}.node  DeskMuster ${pkg.version}  ${pkg.license}  native/${name}.c  SHA-256 ${hash}`;
  });
  return [
    'THIRD-PARTY-NOTICES    DeskMuster ' + pkg.version,
    ...(warnings.length ? ['Internal build. Resolve these items before distribution.', ...warnings] : []),
    'Electron ' + electron + ' MIT https://github.com/electron/electron/releases/tag/v' + electron, read(join(app, 'LICENSE.electron.txt')),
    'Chromium ' + chromium + ' BSD and component licenses https://chromium.googlesource.com/chromium/src/+/' + chromium,
    read(join(app, 'LICENSES.chromium.html')),
    'npm packages, Lucide / Feather icons (ISC and MIT), and installer tools', npmNotices(),
    'NSIS 3.0.4.1 (including elevate.exe) and nsis-resources 3.4.1  https://github.com/electron-userland/electron-builder-binaries/releases  zlib/libpng, bzip2, CPL', read(join(folder, 'nsis-COPYING')),
    'IBM Plex Sans SC  OFL-1.1  https://github.com/IBM/plex', ...fonts, read('src/ui/fonts/OFL.txt'),
    'Application and tray icons, DeskMuster ' + pkg.version + '  ' + pkg.license + '  scripts/icons.mjs',
    ...natives,
    'Node-API 8  https://nodejs.org/dist/v24.17.0/  Zig 0.17.1 MIT https://ziglang.org/download/', read(join(folder, 'zig-LICENSE')),
    'Zig 0.17.1 lib/libc/mingw  ZPL-2.1 and other licenses https://www.mingw-w64.org/', read(join(folder, 'mingw-COPYING')),
    qemuNotices(join(res, 'qemu')), netNotices(join(res, 'net')), image,
  ].join('\n\n') + '\n';
}

export function writeNotices(appOutDir: string, inventory: string) {
  for (const name of ['LICENSE', 'NOTICE']) copyFileSync(name, join(appOutDir, name));
  writeFileSync(join(appOutDir, 'THIRD-PARTY-NOTICES'), inventory);
}

export function afterPack({ appOutDir }: { appOutDir: string }) {
  writeNotices(appOutDir, notices(appOutDir));
}
