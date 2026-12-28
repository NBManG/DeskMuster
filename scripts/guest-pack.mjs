// node scripts/guest-pack.mjs <destination> [guest-directory]
// Boot scripts install the files from pack.cpio appended to the initrd. pack.json lists checksums and compatible images.
// The archive is reproducible and its digest serves as the version.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = join(import.meta.dirname, '../image/guest-pack');
const sum = (data) => createHash('sha256').update(data).digest('hex');
/** Use root ownership and zero timestamps for each newc entry. */
export function cpio(entries) {
  const parts = [], pad = (n) => Buffer.alloc((4 - n % 4) % 4);
  [...entries, { name: 'TRAILER!!!', mode: 0, data: Buffer.alloc(0) }].forEach(({ name, mode, data = Buffer.alloc(0) }, i) => {
    const title = Buffer.from(`${name}\0`), head = [i + 1, mode, 0, 0, 1, 0, data.length, 0, 0, 0, 0, title.length, 0];
    parts.push(Buffer.from('070701' + head.map((n) => n.toString(16).padStart(8, '0').toUpperCase()).join('')), title, pad(110 + title.length), data, pad(data.length));
  });
  return Buffer.concat(parts);
}

/** Match guest/install-vm.sh and require the Chromium sandbox. */
export function browserFlags(source) {
  const flags = source.replaceAll('\r\n', '\n').split('\n').map((l) => l.replace(' --no-sandbox', '')).join('\n');
  if (flags.includes('--no-sandbox')) throw new Error('Cannot build guest pack with --no-sandbox in Chromium flags');
  if (!flags.includes('export CHROMIUM_FLAGS=')) throw new Error('Cannot build guest pack without CHROMIUM_FLAGS in chromium-flags');
  return Buffer.from(flags);
}

export function makePack(guest, desktopOnly = false) {
  const [fits, list] = ['fits.json', 'list.json'].map((f) => JSON.parse(readFileSync(join(here, f), 'utf8'))), HOME = list.home, text = (name) => Buffer.from(readFileSync(join(here, name), 'utf8').replaceAll('\r\n', '\n'));
  for (const [name, want] of Object.entries(fits.shipped)) if (sum(readFileSync(join(guest, name))) !== want) throw new Error(`The guest pack cannot update ${name}. Rebuild the image and update image/guest-pack/fits.json.`);
  const names = readdirSync(guest, { withFileTypes: true }).filter((f) => f.isFile() && !list.left.includes(f.name)).map((f) => f.name).sort();
  if (!names.includes('daemon.py')) throw new Error(`Missing daemon.py in guest source directory ${guest}`);
  let files = [];
  for (const name of names) {
    if (!/^[\w.-]+$/.test(name)) throw new Error(`Invalid guest filename: ${name}`);
    const data = readFileSync(join(guest, name));
    // Windows lacks an executable bit. Look for a shebang.
    for (const to of [`${HOME}/${name}`, ...(list.also[name] ?? [])]) files.push({ name, to, data, sha256: sum(data), mode: data.subarray(0, 2).toString() === '#!' && !name.endsWith('.py') ? '755' : '644' });
  }
  for (const [to, mode] of Object.entries(list.files)) {
    if (!/^\/(etc|usr\/local)\/[\w.@/-]+$/.test(to) || to.includes('..')) throw new Error(`Invalid guest destination: ${to}`);
    const data = text(join('files', to));
    files.push({ name: `s-${to.slice(1).replaceAll('/', '-')}`, to, data, sha256: sum(data), mode });
  }
  // Keep launcher commands and the panel layout in sync with the image.
  for (const [to, source] of Object.entries(list.english)) {
    if (!/^\/(etc|usr\/local|usr\/share\/(applications|deskmuster))\/[\w.@/-]+$/.test(to) || to.includes('..')) throw new Error(`Invalid English destination: ${to}`);
    let data;
    if (to.endsWith('.desktop')) {
      const original = text(join('../files-zh', to)).toString();
      data = Buffer.from(original.replace(/^Name=.*$/m, 'Name=' + source).replace(/^Comment=.*\n/m, ''));
    } else if (source === 'panel') {
      const original = text(join('../files-zh', to)).toString();
      data = Buffer.from(original.replace(/(name="button-title" type="string" value=")[^"]+/, '$1Applications')
        .replace(/(name="digital-date-format" type="string" value=")[^"]+/, '$1%a, %b %d'));
    } else data = text(join('english', source));
    files.push({ name: 'en-' + to.slice(1).replaceAll('/', '-'), to, data, sha256: sum(data), mode: '644' });
  }
  const flags = browserFlags(readFileSync(join(guest, list.flags.from), 'utf8'));
  files.push({ name: 's-browser-flags', to: list.flags.to, data: flags, sha256: sum(flags), mode: '644' });
  // The image can initialize an English desktop even without a keeper update.
  // Omit programs and the version marker so a fallback boot cannot downgrade them.
  if (desktopOnly) files = files.filter(f => f.name.startsWith('en-') || f.name === 's-browser-flags' ||
    f.to === '/etc/chromium/policies/managed/deskmuster.json' || f.to === '/etc/systemd/system/desktop.service.d/folders.conf');
  const version = desktopOnly ? 'desktop' : sum(files.map((f) => `${f.sha256} ${f.mode} ${f.to}\n`).join('')).slice(0, 16), mark = Buffer.from(`${version}\n`);
  if (!desktopOnly) files.push({ name: 'pack.txt', to: `${HOME}/pack.txt`, data: mark, sha256: sum(mark), mode: '644' });
  const FILE = 0o100000, dir = (name) => ({ name, mode: 0o40755 });
  const body = cpio([
    { name: 'scripts/init-bottom/ORDER', mode: FILE | 0o644, data: Buffer.from([...fits.order, '/scripts/init-bottom/guest-pack "$@"', ''].join('\n')) },
    { name: 'scripts/init-bottom/guest-pack', mode: FILE | 0o755, data: text('start') },
    dir('guest-pack'), { name: 'guest-pack/run', mode: FILE | 0o755, data: text('run') }, { name: 'guest-pack/version', mode: FILE | 0o644, data: mark },
    { name: 'guest-pack/list', mode: FILE | 0o644, data: Buffer.from(files.map((f) => `${f.sha256} ${f.mode} ${f.name} ${f.to}\n`).join('')) },
    { name: 'guest-pack/account-zh', mode: FILE | 0o644, data: text('account-zh') },
    dir('guest-pack/files'), ...[...new Map(files.map((f) => [f.name, f])).values()].map((f) => ({ name: `guest-pack/files/${f.name}`, mode: FILE | 0o644, data: f.data })),
  ]);
  if (body.length > 2 << 20) throw new Error('Guest pack exceeds the 2 MiB limit enforced by the keeper');
  return { body, card: { v: 1, version, sha256: sum(body), initrd: Object.keys(fits.initrd), files: Object.fromEntries(files.map((f) => [f.to, f.sha256])) } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [to, guest = 'guest'] = process.argv.slice(2);
  if (!to) throw new Error('usage: node scripts/guest-pack.mjs <folder> [guest]');
  const { body, card } = makePack(guest);
  if (!existsSync(to)) mkdirSync(to, { recursive: true });
  writeFileSync(join(to, 'pack.cpio'), body); writeFileSync(join(to, 'pack.json'), JSON.stringify(card, null, 1) + '\n');
  console.log(`Guest pack ${card.version}: ${Object.keys(card.files).length} files, ${Math.round(body.length / 1024)} KB`);
}
