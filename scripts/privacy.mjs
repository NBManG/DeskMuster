// Report a location and a reason only. A matched line can contain a credential.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { TextDecoder } from 'node:util';
import ts from 'typescript';

const root = join(import.meta.dirname, '..');
process.chdir(root);
const ignored = new Set(['.git', '.cache', '.build', '.kit', 'node_modules', 'dist', 'out', 'vendor', 'release', '__pycache__']);
function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (ignored.has(name)) continue;
    const child = join(dir, name);
    if (lstatSync(child).isDirectory()) yield* walk(child);
    else yield relative(root, child).split(sep).join('/');
  }
}
const paths = existsSync('.git')
  ? execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean)
  : [...walk(root)];
const reviewed = JSON.parse(readFileSync('scripts/reviewed-media.json', 'utf8'));
const hash = value => createHash('sha256').update(value).digest('hex');
const han = /\p{Script=Han}/u;
let issues = 0;
function report(path, why, line) {
  if (issues++ < 60 || process.argv.includes('--verbose')) console.error(path + (line ? ':' + line : '') + ' ' + why);
}

// Local checks may add private identifiers without exposing them in a checkout.
const namesFile = process.env.GITHUB_ACTIONS === 'true' ? null
  : process.env.DESKMUSTER_PRIVACY_FILE || (existsSync('.git')
    ? execFileSync('git', ['rev-parse', '--git-path', 'deskmuster-private-ids.json'], { encoding: 'utf8' }).trim()
    : null);
function localIds() {
  if (!namesFile || !existsSync(namesFile)) return new Set();
  try {
    const values = JSON.parse(readFileSync(namesFile, 'utf8'));
    if (Array.isArray(values) && values.every(x => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x))) return new Set(values);
  } catch { /* Keep the private filename and contents out of logs. */ }
  throw new Error('Invalid local privacy settings');
}
const privateIds = localIds();
const checked = new Map();
function privateName(text) {
  if (!privateIds.size) return false;
  const scrubbed = text.replace(/https:\/\/github\.com\/[\w.-]+\/DeskMuster\b/gi, '');
  for (const [word] of scrubbed.matchAll(/[a-z\d]+(?:-[a-z\d]+)*/gi)) {
    if (word.length < 6 || word.length > 64) continue;
    const id = word.toLowerCase();
    if (!checked.has(id)) checked.set(id, privateIds.has(hash(id)));
    if (checked.get(id)) return true;
  }
  return false;
}
const personal = [
  ['local user path', /(?:\/mnt\/[a-z]\/users\/|[a-z]:[\\/]+users[\\/]+|\/Users\/)(?!sample-name[\\/]|some one[\\/]|[\p{Script=Han} ]+[\\/])[^\\/\s]+[\\/]/iu],
  ['home directory', /\/home\/(?!(?:user|office|app|alice|other|other-user)\/)[a-z_][\w.-]*\//i],
  ['internal task reference', /(?:orca[_]session_id|bot-group[-]member-|(?:task|ctx|msg)_[0-9a-f]{10,})/i],
  ['private key material', /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/],
  ['access token', /(?:github_pat_|gh[pousr]_|AKIA|AIza)[a-zA-Z0-9_-]{16,}/],
  ['provider credential or fragment', /\bsk-(?:or-v1-|ant-)(?:[a-z\d_.-]{3,}|[.…*•]+[a-z\d]+)/i],
  ['embedded credentials', /https?:\/\/[^/\s:@]+:[^/\s@]+@/i],
];
const email = /[\w.+-]+@(?!([\w-]+\.)*example\.(?:org|net|com)\b|[\w.-]*\.(?:example|test)\b)[a-z\d-]+(?:\.[a-z\d-]+)*\.[a-z]{2,}\b/i;
const testPath = /^(?:tests\/|guest\/tests\/|image\/tests?\/)/;
function scan(path, text, upstream = false) {
  let line = 0;
  for (let value of text.split(/\r?\n/)) {
    line++;
    if (testPath.test(path)) {
      value = value.replace(/\bsk-or-v1-(?:test-(?:good|bad|SECRET-aaaaaaaaaaaa)-demo|…demo)\b/g, '');
    }
    // These strings belong to a URL rejection case, a systemd unit and icon scale suffixes.
    if (path === 'guest/tests/packages_test.py') value = value.replace(/https?:\/\/[^/@\s]+@host\/debian/g, '');
    if (path === 'image/vm.sh') value = value.replace(/getty@tty1\.service/g, '');
    if (path === 'scripts/reviewed-media.json') value = value.replace(/@[\d.]+x\.png/g, '');
    if (privateName(value)) report(path, 'local identifier', line);
    for (const [reason, pattern] of personal) if (pattern.test(value)) report(path, reason, line);
    const registryNotice = path === 'package-lock.json' && /^\s*"deprecated":/.test(value);
    if (!upstream && !registryNotice && value.includes('@') && email.test(value)) report(path, 'email address', line);
  }
}

// Match a language tag as a whole path component or filename token.
const chineseLocale = /(?:^|[./_-])zh(?:$|[./_-])/i;
const exceptions = new Map([
  ['native/licenses/image.json.gz', 'Preserve the original copyright and license notices in the image inventory.'],
  ['guest/office_files.py', 'The standalone office helper recognizes Chinese numerals and fonts. The installer pins its digest.'],
  ['guest/own/audit.py', 'Check the localized download directory before installing the guest service on an imported disk.'],
  ['guest/own/probe.py', 'Probe Chinese input before the guest service is available.'],
  ['image/guest/trust.py', 'The desktop login hook locates shortcuts before any application modules load.'],
  ['image/guest-pack/files/etc/chromium/policies/managed/deskmuster.json', 'The guest pack mirrors the Chromium policy path and sets the localized download directory.'],
  ['image/guest-pack/files/usr/local/lib/deskmuster/folders', 'The guest pack mirrors the startup script path and creates localized folders on boot.'],
]);

function checkTypescript(path, text) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const fail = (at, why) => report(path, why, file.getLineAndCharacterOfPosition(at).line + 1);
  function visit(n) {
    const children = n.getChildren(file);
    if (!children.length) {
      const offset = text.slice(n.pos, n.getStart(file)).search(han);
      if (offset >= 0) fail(n.pos + offset, 'comment must be in English');
      if (han.test(n.getText(file)) && !ts.isStringLiteralLike(n) && !ts.isTemplateLiteralToken(n)
        && n.kind !== ts.SyntaxKind.RegularExpressionLiteral) fail(n.pos, 'unexpected Chinese source text');
    }
    if (ts.isCallExpression(n) && /^(?:test|it|describe)(?:\.|$)/.test(n.expression.getText(file))) {
      const title = n.arguments[0];
      if (title && (ts.isTemplateExpression(title) || ts.isStringLiteralLike(title))) {
        if (han.test(title.getText(file))) fail(title.pos, 'test name must be in English');
      }
    }
    children.forEach(visit);
  }
  visit(file);
}

// Python's tokenizer distinguishes comments from hashes inside strings and regular expressions.
const pythonCheck = String.raw`import ast, io, re, sys, tokenize
s = sys.stdin.read()
def check(value, n):
    if re.search(r'[\u3400-\u9fff]', value):
        print(n)
for token in tokenize.generate_tokens(io.StringIO(s).readline):
    if token.type in (tokenize.COMMENT, tokenize.NAME):
        check(token.string, token.start[0])
for node in ast.walk(ast.parse(s)):
    if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
        check(ast.get_docstring(node, clean=False) or '', getattr(node, 'lineno', 1))`;

function language(path, text) {
  if (!han.test(text) || path === 'README.zh-CN.md') return;
  if (!chineseLocale.test(path) && !exceptions.get(path)) {
    report(path, 'Chinese requires a zh path or a documented exception', text.split('\n').findIndex(x => han.test(x)) + 1);
    return;
  }
  if (path === 'native/licenses/image.json.gz') return;
  if (/\.[mc]?[jt]sx?$/.test(path)) checkTypescript(path, text);
  else if (path.endsWith('.py')) {
    const lines = execFileSync('python3', ['-I', '-c', pythonCheck], { input: text, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    for (const n of lines.trim().split(/\s+/).filter(Boolean)) report(path, 'Python comment, name or docstring must be in English', Number(n));
  } else {
    const comments = /\.(?:c|h|cpp|hpp)$/.test(path)
      ? /\/\*[\s\S]*?\*\/|\/\/[^\n]*/g
      : /\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(?:^|[ \t])(?:#|\/\/|;)[^\n]*/gm;
    for (const m of text.matchAll(comments)) {
      if (han.test(m[0])) report(path, 'comment must be in English', text.slice(0, m.index).split('\n').length);
    }
    if (/\.md$/i.test(path)) report(path, 'documentation must be in English');
  }
}

const spreadsheet = String.raw`import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    if sum(m.file_size for m in z.infolist()) > 16 * 1024**2:
        raise ValueError()
    for m in z.infolist():
        if not m.filename.endswith(('.xml', '.rels')):
            raise ValueError()
        print(z.read(m).decode())`;
function inspect(path) {
  if (han.test(path) || privateName(path) || email.test(path.replace(/@[\d.]+x\.png/g, ''))
    || personal.some(([, pattern]) => pattern.test(path))) return report('[filename hidden]', 'unexpected filename');
  if (/(?:^|\/)(?:\.env(?:\.|$)|test-results\/|\.npmrc\.local|id_rsa|id_ed25519)|\.(?:key|pub|p12|pfx|pem|qcow2|vdi|vmdk|vhdx|log)$/i.test(path)) {
    if (path !== 'native/release-public.pem') report(path, 'local data or credential file');
    return;
  }
  if (!lstatSync(path).isFile()) return report(path, 'unexpected link or special file');
  if (path === 'guest/own/linuxmint.asc') return;
  const data = readFileSync(path);
  if (/\.(?:webp|gif|png|ico|svg)$/i.test(path)) {
    if (reviewed[path] !== hash(data)) report(path, 'unreviewed image or animation');
    if (/\.(?:webp|png|ico)$/i.test(path) && /(?:eXIf|EXIF|XMP |iTXt|zTXt|tEXt)/.test(data.toString('latin1'))) report(path, 'image metadata');
    if (path.endsWith('.gif') && data.length >= 10_000_000) report(path, 'animation must be under 10 MB');
    if (!path.endsWith('.svg')) return;
  }
  if (path.endsWith('.xlsx')) {
    const xml = execFileSync('python3', ['-I', '-c', spreadsheet, path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    scan(path, xml);
    return language(path, xml);
  }
  if (path.endsWith('.node') || path.endsWith('.woff2')) {
    for (const enc of ['latin1', 'utf16le']) scan(path, data.toString(enc).replace(/[^\x20-\x7e]/g, '\n'), true);
    return;
  }
  const raw = path.endsWith('.gz') ? gunzipSync(data, { maxOutputLength: 32 << 20 }) : data;
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  const upstream = /^(?:native\/licenses\/(?!gaps\.json)|src\/ui\/(?:fonts\/OFL|lucide-LICENSE)\.txt)/.test(path);
  scan(path, text, upstream);
  language(path, text);
}

for (const path of paths) {
  try { inspect(path); }
  catch { report(path, 'could not inspect file'); }
}
if (issues) {
  console.error(issues + ' privacy or language check(s) failed. No matched content was printed.');
  process.exitCode = 1;
} else console.log('Checked ' + paths.length + ' files.');
