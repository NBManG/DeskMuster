// Use disposable copies of verified cloud disks. Keep own-fixture.sh next to the bundle.
// Run on Windows with WHPX, two cores, 3 GB of memory and 13 GB of free space.
// npx esbuild tests/windows/own-image.ts --bundle --platform=node --target=node24 --format=esm --banner:js='import {createRequire as nodeRequire} from "node:module";const require=nodeRequire(import.meta.url);' --outfile=out/own-image.mjs
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { freemem } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { find, sweep } from '../../scripts/sweep.mjs';
import { createHands } from '../../src/backend/hands/client.ts';
import type { Agent } from '../../src/backend/machines/index.ts';
import { KeeperMachines } from '../../src/backend/machines/keeper.ts';
import { modelInfo } from '../../src/backend/models.ts';
import { RealBackend } from '../../src/backend/real/real.ts';
import { createRelay } from '../../src/backend/relay/relay.ts';
import { Images } from '../../src/keeper/images.ts';
import { prepare } from '../../src/keeper/own.ts';
import { places } from '../../src/keeper/places.ts';
import type { Native } from '../../src/shell/live.ts';
import { setup } from '../../src/text/setup.ts';
import { alive } from '../../src/wire/launch.ts';
import { answer, type Asked } from '../fake/model.ts';

const [own, qemu, net, mode] = process.argv.slice(2) as [string, string, string, string];
assert(process.platform === 'win32' && process.env.DESKMUSTER_PLACES && process.env.DESKMUSTER_MEASURING);
assert([own, qemu, net].every(isAbsolute) && own === process.cwd() && ['fixture', 'gnome-stage', 'gnome-fixture', 'ubuntu-fixture', 'ok', 'gnome', 'ubuntu', 'cancel', 'kill', 'offline', 'unplugged', 'no-account'].includes(mode));
const data = join(own, mode + '-' + Date.now()), images = join(own, 'images'), script = join(own, 'dist/keeper/main.mjs'), native = join(own, 'dist/native/screen.node');
const ubuntu = mode.startsWith('ubuntu'), gnome = mode.startsWith('gnome'), fixture = mode.endsWith('fixture');
const original = join(own, ubuntu ? 'noble-20261211/ubuntu.qcow2' : 'input/debian-13-nocloud-amd64-20261217-2695.qcow2');
const source = join(own, ubuntu ? 'ubuntu.qcow2' : gnome ? 'gnome.qcow2' : 'desktop.qcow2');
const expected = ubuntu ? '998917f30f02a11770923b651ee0b8526b54096b375981b4b3d1fbf232e59b60' : '614fad3eb62fa8863cff30e27dd5728e61a815f07d31e1c369da9afa00f5109ce5cfbb156a62136872f488d6e1537be4939213af180664154528173596a4437a';
const GB = 2 ** 30, start = Date.now();
const log = (...words: unknown[]) => {
  const row = [((Date.now() - start) / 1000).toFixed(2), ...words].join(' ');
  if (existsSync(data)) appendFileSync(join(data, 'check.log'), row + '\n');
  console.log(row);
};
const used = (dir: string): number => readdirSync(dir, { withFileTypes: true }).reduce((n, f) => {
  if (f.isSymbolicLink()) return n;
  const path = join(dir, f.name);
  try { return n + (f.isDirectory() ? used(path) : statSync(path).size); } catch { return n; }
}, 0);
const space = () => { const bytes = used(own); log('own bytes', bytes, 'free GiB', (freemem() / GB).toFixed(2)); assert(bytes <= 13e9); };
const spec = { cores: 2, memory: 3, disk: 7, apps: [] }, display = { width: 1920, height: 1080, scale: 1 };
const hash = async (path: string) => {
  const sha = createHash(ubuntu && path === original ? 'sha256' : 'sha512');
  for await (const block of createReadStream(path)) sha.update(block as Buffer);
  return sha.digest('hex');
};
const until = async (test: () => boolean, seconds = 180) => {
  const end = Date.now() + seconds * 1000;
  while (!test()) { assert(Date.now() < end, 'Timeout'); await new Promise((ok) => setTimeout(ok, 250)); }
};

const staged = join(own, 'gnome-stage.qcow2');
function expand(out: string) {
  assert(!existsSync(out));
  copyFileSync(original, out);
  execFileSync(join(qemu, 'qemu-img.exe'), ['resize', '-q', '-f', 'qcow2', out, '5G'], { windowsHide: true });
}
function checkStage() {
  execFileSync(join(qemu, 'qemu-img.exe'), ['compare', '-q', '-f', 'qcow2', '-F', 'qcow2', original, staged], { windowsHide: true });
}

async function disk() {
  assert(!existsSync(source));
  const { leash } = createRequire(import.meta.url)(native) as { leash(pid: number): void };
  const root = new Images({ dir: images, ours: false, seen: join(data, 'fixture-images.json') });
  const image = await root.ready(root.newest().replace(/-test$/, ''));
  const scripts = join(data, 'source'), out = join(data, 'disk.qcow2');
  mkdirSync(scripts);
  const shell = readFileSync(join(import.meta.dirname, 'own-fixture.sh'), 'utf8');
  writeFileSync(join(scripts, 'install.sh'), shell.replace('desktop=xfce', 'desktop=' + (ubuntu ? 'none' : gnome ? 'gnome' : 'xfce')));
  for (const f of ['packages.py', 'linuxmint.asc']) writeFileSync(join(scripts, f), '');
  const stop = new AbortController();
  const place = await places(process.env.DESKMUSTER_PLACES!, process.env.DESKMUSTER_MEASURING!).claim('own-image-fixture', stop.signal, 4.5);
  try {
    if (gnome && existsSync(staged)) { checkStage(); renameSync(staged, out); }
    else expand(out);
    log('Start temporary computer', data);
    await prepare({ id: 'fixture', dir: data, qemu, net, image, leash, relay: 0, display, ...spec }, { path: original, driver: 'qcow2' }, 5,
      { stop, choose: null, reserve: () => 0, report: (row) => log('fixture', row.stage) }, (pid) => { place.hold(pid); log('QEMU', pid); }, scripts);
    assert.equal(await hash(original), expected);
    renameSync(out, source);
    log('desktop bytes', statSync(source).size, 'SHA512', await hash(source));
  } finally { place.free(); rmSync(out, { force: true, maxRetries: 5 }); }
}

async function view(backend: RealBackend, id: string, pid: number) {
  const screen = createRequire(import.meta.url)(native) as Native;
  const link = screen.open(pid), pixels = new Uint32Array(display.width * display.height);
  const seen = new Set<number>();
  let blank = 0, torn = 0, lit = 0;
  try {
    assert((await backend.joinScreen(id, Buffer.from(link.main).toString('base64'))).ok);
    screen.attach(link.id, () => {}, new Uint8Array(link.listen).buffer);
    const tick = setInterval(() => {
      const got = screen.take(link.id, pixels.buffer);
      if (!got || got[2] <= 0 || got[5] !== display.width || got[6] !== display.height) return;
      let black = true;
      for (let i = 0; i < pixels.length; i += 521) if (pixels[i]! & 0xf0f0f0) { black = false; break; }
      if (black) { blank++; return; }
      if (!lit++) log('Display active', pid);
      const rows = [80, 520, 975].map((y) => pixels[display.width * y + 240]! & 0xffffff);
      if (!rows.some((p) => (p & 0xff00ff) === 0x4c00c3)) return;
      if (rows.every((p) => p === rows[0])) seen.add(rows[0]!);
      else torn++;
    }, 12);
    return {
      close() { clearInterval(tick); screen.close(link.id); log('Live frame', lit, 'Black frame', blank, 'Frames with color blocks', seen.size, 'top and bottom differ', torn); },
      lit: () => lit > 0,
      colors: () => seen.size,
    };
  } catch (e) { screen.close(link.id); throw e; }
}

const sample = `import os, pwd, stat, time
from pathlib import Path
from Xlib import X, display
assert os.geteuid() >= 1000 and set(os.getgroups()) <= {os.getgid()}
config = Path('/etc/deskmuster/desktop')
assert stat.S_ISREG(config.lstat().st_mode) and config.stat().st_uid == 0 and not os.access(config, os.W_OK)
user, browser = config.read_text().splitlines()
assert user == pwd.getpwuid(os.getuid()).pw_name == 'office'
assert browser in ('/usr/lib/chromium/chromium', '/opt/google/chrome/chrome')
assert not os.path.lexists('/usr/local/lib/deskmuster/browser-path')
assert os.path.isfile('/usr/bin/xfwm4') and os.path.isfile('/usr/bin/xfce4-panel')
${gnome ? "assert os.path.isfile('/usr/bin/gnome-shell')" : ''}
${ubuntu ? 'import sys; assert sys.version_info[:2] == (3, 12)' : ''}
d = display.Display()
w = d.screen().root.create_window(120, 40, 600, 980, 0, X.CopyFromParent, override_redirect=1)
w.map()
g = w.create_gc()
for i in range(120):
    g.change(foreground=0x4c00c3 + (i << 8))
    w.fill_rectangle(g, 0, 0, 600, 980)
    d.flush()
    time.sleep(.034)
d.close()
from office_files import write_document
write_document('Sample.docx', 'Sample', ['Meeting today'])`;

function model(body: Asked & { model: string }) {
  const tools = new Set((body.tools ?? []).map((t) => t.function.name));
  const usage = { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050, cost: 0 };
  if (['arrange', 'look', 'verdict'].some((s) => tools.has(s)) || JSON.stringify(body.tools ?? []).includes('"known"')) {
    return { ...answer(body) as object, usage };
  }
  const seen = body.messages.filter((m) => m.role === 'tool');
  const obs = JSON.stringify(seen).match(/obs-[0-9a-f]{32}/g)?.at(-1);
  function assess() {
    const rows = body.messages.filter((m) => m.role === 'user').map((m) => typeof m.content === 'string' ? m.content :
      Array.isArray(m.content) ? m.content.map((s: { text?: string }) => s.text ?? '').join('\n') : '');
    const raw = rows.find((r) => r.startsWith('{')) ?? '';
    for (let end = raw.lastIndexOf('}') + 1; end > 1; end = raw.lastIndexOf('}', end - 2) + 1) {
      let data;
      try { data = JSON.parse(raw.slice(0, end)); } catch { continue; }
      const { results, requirements } = data.context as { results: { step_id?: string; id?: string }[]; requirements: { requirement_id: string }[] };
      const evidence = results.flatMap((r) => {
        const id = /obs-[0-9a-f]{32}/.exec(JSON.stringify(r))?.[0];
        return id ? [{ step_id: r.step_id ?? r.id, observation_id: id }] : [];
      });
      return { conclusion: 'Done', requirements: requirements.map(({ requirement_id }) => ({ requirement_id, status: 'satisfied', reason: 'Checked', evidence })) };
    }
    throw new Error('no context');
  }
  const command = `cd /home/office/work && python3 -c "${sample}" && echo ok`;
  const [name, args] = tools.has('propose_plan') ? ['propose_plan', { steps: [{ id: 'n1s0', profile: 'terminal_use', description: 'SAVE', dependencies: [] }], requirements: [] }]
    : tools.has('assess') ? ['assess', assess()]
    : seen.length ? ['terminate', { status: 'completed', conclusion: 'Saved', evidence: obs ? [obs] : [], state: '', facts: [] }]
      : ['terminal', { command: 'run', shell_command: command }];
  const message = tools.size ? { role: 'assistant', content: null, tool_calls: [{ id: 'c' + Date.now(), type: 'function', function: { name, arguments: JSON.stringify(args) } }] }
    : { role: 'assistant', content: 'Saved.' };
  return { id: 'fake', object: 'chat.completion', created: 1, model: body.model, provider: 'Fake', choices: [{ index: 0, finish_reason: tools.size ? 'tool_calls' : 'stop', message }], usage };
}

async function check(path: string) {
  const before = await hash(path);
  const server = createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(part as Buffer);
    try {
      const reply = req.url?.endsWith('/key') ? { data: { limit_remaining: 100 } } : model(JSON.parse(Buffer.concat(parts).toString()));
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
    } catch { res.writeHead(400).end('{}'); }
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const dir = join(data, 'machines'), hands = createHands();
  const machines = new KeeperMachines({ dir, script, env: { DESKMUSTER_IMPORT_TEST: mode === 'unplugged' ? mode : '1', DESKMUSTER_QEMU: qemu, DESKMUSTER_NET: net, DESKMUSTER_IMAGES: images } });
  let agent!: Agent;
  const backend = new RealBackend({ data, machines, hands: { ...hands, last: (a) => { agent = a; return hands.last(a); } }, secrets: { get: async () => null, set: async () => {}, remove: async () => {} },
    relay: createRelay({ ledger: join(data, 'ledger.jsonl'), grants: join(data, 'grants.json'), url: () => url, route: modelInfo, log: () => {} }) });
  const state = backend.state;
  const steps = new Set<string>();
  let fail: Promise<void> | null = null;
  const keeperPid = () => (JSON.parse(readFileSync(join(dir, 'keeper.json'), 'utf8')) as { pid: number }).pid;
  const interrupt = async (task: string) => {
    await new Promise((ok) => setTimeout(ok, 1000));
    const pid = keeperPid();
    assert(pid > 0 && alive(pid));
    log(mode, 'keeper', pid);
    if (mode === 'cancel') assert((await backend.call('cancel', { task })).ok);
    else if (mode === 'kill') assert(sweep(dirname(process.execPath), start, { pid }).some(p => p.pid === pid));
    else {
      const links = find(net, start).filter(p => p.name === 'quicksand-net.exe');
      assert(links.length === 1 && links[0]);
      const child = links[0].pid;
      log('own network', child);
      assert(sweep(net, start, { pid: child }).some(p => p.pid === child));
    }
  };
  let lastAmount = '';
  backend.onUpdate = () => {
    const prep = state.tasks.find((t) => t.kind === 'setup');
    if (!prep) return;
    const line = Object.values(setup.steps)[prep.steps.findIndex((s) => s.state === 'doing')];
    if (line && !steps.has(line)) {
      log(prep.line);
      steps.add(line);
      if (line === setup.steps.install && ['cancel', 'kill', 'offline'].includes(mode)) {
        fail = interrupt(prep.id);
        fail.catch(() => {});
      }
    } else if (line === setup.steps.install && prep.line !== lastAmount) log(prep.line);
    lastAmount = prep.line;
  };
  let live: Awaited<ReturnType<typeof view>> | undefined;
  backend.display(display);
  backend.run();
  try {
    await until(() => state.memory.total > 0);
    await backend.call('setKey', { provider: 'openrouter', key: 'sk-or-v1-test-good-demo' });
    await until(() => state.providers.some((p) => p.state === 'ok'));
    backend.grant('test-disk', path);
    await backend.call('setSettings', { language: 'en' });
    assert((await backend.call('createComputers', { name: 'Original system', count: 1, spec, flag: 'teal',
      image: { file: { id: 'test-disk', name: basename(path), size: statSync(path).size, folder: '' } } })).ok);
    const id = state.computers[0]!.id;
    const ready = async () => until(() => {
      assert(state.computers.length && state.computers[0]?.state !== 'failed', state.headline?.text);
      return state.computers[0]?.state === 'on';
    }, 3600);
    if (!['ok', 'gnome', 'ubuntu'].includes(mode)) {
      await until(() => !state.computers.length || state.computers[0]?.state === 'on', 900);
      await fail;
      log(state.headline?.text);
      assert.equal(state.computers.length, 0);
      if (mode === 'no-account') {
        assert.deepEqual([...steps].slice(-1), [setup.steps.desktop]);
        assert(state.headline?.text.includes('regular account'));
      } else {
        assert.deepEqual([...steps].slice(-1), [setup.steps.install]);
        if (mode !== 'unplugged') assert(fail);
        if (mode === 'offline' || mode === 'unplugged') assert.match(state.headline?.text ?? '', /components.*didn’t finish downloading.*can’t pick up where it left off.*online.*again/);
        if (mode === 'cancel') assert(state.headline?.text.includes('Setup canceled'));
      }
      await until(() => !existsSync(join(dir, id)));
      assert.deepEqual(await machines.connect({ relay: 1 }), []);
      assert.equal(await hash(path), before);
      log('Cleaned up, source unchanged');
      return;
    }
    await ready();
    log('Ready, new disk size in bytes', statSync(join(dir, id, 'disk.qcow2')).size);
    assert.equal(steps.size, 9);
    assert.equal(JSON.parse(readFileSync(join(dir, id, 'machine.json'), 'utf8')).imported, true);
    assert(agent);
    assert.equal(await hash(path), before);
    assert(state.computers[0]!.screen?.kind === 'live');
    live = await view(backend, id, state.computers[0]!.screen.pid);
    await until(live.lit, 10);
    const shot = await hands.shot(agent, null);
    assert(shot.length > 1024);
    writeFileSync(join(data, 'desktop.png'), shot);
    log('Desktop screenshot', shot.length);
    const received = join(data, 'received.txt');
    await hands.fetch(agent, 'kept.txt', received);
    assert.equal(readFileSync(received, 'utf8').trim(), 'preserved');
    await hands.put(agent, 'again.txt', received);
    assert((await backend.call('takeOver', { computer: id })).ok);
    assert((await backend.call('handBack', { computer: id })).ok);
    log('File transfer, takeover passed, shut down');
    live.close(); live = undefined;
    await backend.call('shutDown', { computer: id });
    await until(() => !state.computers[0]?.screen);
    assert((await backend.call('start', { computer: id })).ok);
    await ready();
    log('Restarted');
    const screen = state.computers[0]!.screen;
    assert(screen?.kind === 'live');
    live = await view(backend, id, screen.pid);
    await until(live.lit, 10);
    assert((await backend.call('tell', { text: 'Prepare Sample', task: null, to: id, files: [] })).ok);
    await until(() => {
      const task = state.tasks.find((t) => t.title === 'Sample');
      if (task?.state === 'asking') { log(task.question?.text); throw new Error('Task did not finish'); }
      return task?.state === 'done';
    });
    const file = state.tasks.find((t) => t.title === 'Sample')!.files[0]!;
    assert((await backend.save([file.id], data)).ok);
    assert(readFileSync(join(data, file.name)).subarray(0, 2).equals(Buffer.from('PK')));
    const pictures = live.colors();
    live.close(); live = undefined;
    assert(pictures > 10, 'Not enough live frames');
    assert((await backend.call('remove', { computer: id })).ok);
    await until(() => !existsSync(join(dir, id)));
    assert.equal(await hash(path), before);
    log('Passed, source unchanged, files preserved, dispatch after restart, save and delete. ');
  } finally {
    live?.close();
    for (const c of state.computers) {
      const t = state.tasks.find((t) => t.id === c.task);
      if (t) await backend.call('cancel', { task: t.id });
      await machines.remove(c.id);
    }
    await backend.close('quit');
    server.close();
    server.closeAllConnections();
    assert.equal(await hash(path), before);
    log('Source disk SHA512', before);
  }
}

space();
assert(used(own) + (fixture ? 5 : spec.disk) * GB + 250_000_000 <= 13e9);
assert.equal(statSync(original).size, ubuntu ? 244645888 : 410386432);
assert.equal(await hash(original), expected);
mkdirSync(data);
try {
  if (mode === 'gnome-stage') {
    assert(!existsSync(source));
    expand(staged);
    checkStage();
    assert.equal(await hash(original), expected);
    log('GNOME test disk expanded to 5 GiB, source unchanged, no boot or installation', statSync(staged).size);
  } else if (fixture) await disk();
  else await check(mode === 'no-account' ? original : source);
} finally { space(); }
