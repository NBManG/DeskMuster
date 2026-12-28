import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { URL } from 'node:url';
import { world } from './second/tests/fake/world.ts';
import { answer } from './second/tests/fake/model.ts';

const mode = process.argv[2], from = mode === 'rollback' ? 'second' : 'first', to = mode === 'rollback' || mode === 'control' ? 'first' : 'second';
const work = resolve(mode), data = join(work, 'data'), vm = join(work, 'qemu'), version = '20261226-6', image = join(data, 'images', version);
const spec = { cores: 2, memory: 2, disk: 40, apps: [] };
const sha = x => createHash('sha256').update(x).digest('hex');
const read = path => JSON.parse(readFileSync(join(data, path), 'utf8'));
const keeper = () => read('machines/keeper.json'), backend = () => read('backend.json');
const key = 'fake-local-fixture-0000000000';

mkdirSync(work);
mkdirSync(vm);
mkdirSync(image, { recursive: true });
for (const name of ['quicksand-net', 'qemu-img', 'qemu-system-x86_64']) {
  const script = '#!/bin/sh\nexec "' + process.execPath + '" "' + resolve('qemu.ts') + '" ' + name + ' "' + vm + '" "$@"\n';
  writeFileSync(join(vm, name), script, { mode: 0o755 });
}
const sha256 = {};
for (const name of ['base.qcow2', 'vmlinuz', 'initrd.img']) {
  const value = name + ' ' + version;
  sha256[name] = sha(value);
  writeFileSync(join(image, name), value);
}
writeFileSync(join(image, 'image.json'), JSON.stringify({ v: 1, version, append: 'mitigations=auto', sha256 }));

const w = await world(join(work, 'fake'));
async function rpc(what, ...args) {
  const res = await (await fetch(w.url + '/rpc', { method: 'POST', body: JSON.stringify({ what, args }) })).json();
  if (res.error) throw Error(what + JSON.stringify(res.error));
  return res.value;
}
// Model selection may include a vision trial before a single task runs.
const { PNG } = createRequire(resolve('second/package.json'))('pngjs');
function trial(request) {
  const content = request.messages[0].content;
  const point = { red_x: 1, red_y: 2, blue_x: 3, blue_y: 4 };
  if (Array.isArray(content)) {
    const url = content.find(part => part.type === 'image_url').image_url.url;
    const { width, data } = PNG.sync.read(Buffer.from(url.split(',')[1], 'base64'));
    for (const color of ['red', 'blue']) {
      const channel = color === 'red' ? 0 : 2, pixels = [];
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + channel] > 200 && data[i + 1] < 80) pixels.push(i / 4);
      }
      assert(pixels.length > 0, 'Missing ' + color + ' marker');
      const middle = pixels[Math.floor(pixels.length / 2)];
      point[color + '_x'] = middle % width;
      point[color + '_y'] = Math.floor(middle / width);
    }
  }
  const call = { id: 'trial', type: 'function', function: { name: 'point', arguments: JSON.stringify(point) } };
  return {
    choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', tool_calls: [call] } }],
    usage: { prompt_tokens: 32, completion_tokens: 4 },
  };
}

let relay, amount = 0;
const provider = createServer(async (q, r) => {
  let s = '';
  for await (const b of q) s += b;
  const x = s ? JSON.parse(s) : {};
  const reply = y => r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(y));
  if (q.url === '/down') { await rpc('shutDown', x.id); return reply({}); }
  if (q.url === '/up') {
    relay = Number(new URL(x.model).port);
    await rpc('connect', { relay });
    await rpc('create', { id: x.id, spec, image: null });
    await rpc('boot', x.id);
    w.machines.get(x.id).agent.token = x.token;
    return reply({});
  }
  assert(q.headers.authorization === 'Bearer ' + key);
  if (q.url === '/key') return reply({ data: { limit_remaining: 100 } });
  if (q.url === '/models') return reply({ data: [] });
  assert.equal(q.url, '/chat/completions');
  const out = x.tools?.[0]?.function.name === 'point' ? trial(x) : x.tools?.length ? answer(x) : { choices: [{ message: { role: 'assistant', content: 'ok' } }], usage: { prompt_tokens: 32, completion_tokens: 4 } };
  // Older backends cap task titles at 16 characters even in English.
  if (x.tools?.[0]?.function.name === 'arrange') {
    const call = out.choices[0].message.tool_calls[0].function;
    const plan = JSON.parse(call.arguments);
    for (const task of plan.tasks) {
      if (task.title === 'Remove duplicates') task.title = task.short = 'Clean up list';
      if (task.title === 'Compare restaurants') task.title = task.short = 'Restaurants';
    }
    call.arguments = JSON.stringify(plan);
  }
  out.usage.cost = 0.001;
  amount++;
  reply(out);
});
await new Promise(done => provider.listen(0, '127.0.0.1', done));
const env = {
  DESKMUSTER_SUPERVISE: '1',
  MOCK_WORLD: w.url, MOCK_PROVIDER: 'http://127.0.0.1:' + provider.address().port,
  DESKMUSTER_QEMU: vm, DESKMUSTER_NET: vm, DESKMUSTER_BACKEND: 'real', DESKMUSTER_DATA: data,
};
async function open(ver) {
  const { BackendLink } = await import('./' + ver + '/dist/shell/link.mjs');
  return new BackendLink({ data, script: resolve(ver, 'dist/backend/main.mjs'), env });
}
let shell = await open(from);
const tasks = () => shell.state?.tasks ?? [];
const question = () => tasks().find(t => t.state === 'asking');
const done = () => tasks().filter(t => t.state === 'done').length;
const on = () => shell.state?.computers.filter(c => c.state === 'on').length === 2;
const machines = () => [...w.machines.values()];
const starts = () => w.log.filter(x => x.startsWith('start '));
async function until(fn) {
  const stop = Date.now() + 15_000;
  while (!fn()) { if (Date.now() > stop) throw Error('Timed out waiting for ' + fn); await sleep(25); }
}
async function call(what, args = {}) {
  const x = await shell.call(what, args);
  if (!x.ok) throw Error(what + ' ' + JSON.stringify(x));
}
async function quit() {
  await call('quit');
  shell.stop();
  await until(() => !existsSync(join(data, 'backend.json')) && !existsSync(join(data, 'machines/keeper.json')));
}
const headers = token => ({ authorization: 'Bearer ' + token, 'content-type': 'application/json' });
const ping = async token => (await fetch('http://127.0.0.1:' + relay + '/v1/models', { headers: headers(token) })).status;
async function spend(job) {
  const r = await fetch('http://127.0.0.1:' + relay + '/v1/chat/completions', {
    method: 'POST', headers: headers(job.using),
    body: JSON.stringify({ model: job.order.model.name, messages: [{ role: 'user', content: 'test' }], max_tokens: 8 }),
  });
  assert.equal(r.status, 200);
  await r.text();
}
function money() {
  const rows = readFileSync(join(data, 'ledger.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const reserved = rows.filter(x => x.reserve), settled = rows.filter(x => x.settle);
  assert.equal(settled.length, amount);
  assert.equal(reserved.length, amount);
  assert.deepEqual(reserved.map(x => x.reserve).sort(), settled.map(x => x.settle).sort());
  assert.equal(new Set(settled.map(x => x.settle)).size, amount);
  assert(settled.every(x => x.usd === .001));
  return rows;
}
function files() {
  const hashes = {};
  for (const name of readdirSync(data, { recursive: true })) {
    if (/(disk\.qcow2|machine\.json|\.xlsx|\.docx)$/.test(name)) hashes[name] = sha(readFileSync(join(data, name)));
  }
  for (const m of machines()) hashes[m.id] = sha(readFileSync(join(m.keep, 'My files')));
  return hashes;
}
function checkFiles(before) {
  const after = files();
  for (const name of Object.keys(before)) assert.equal(after[name], before[name], name);
}
function snapshot() {
  const db = new DatabaseSync(join(data, 'deskmuster.db'), { readOnly: true });
  try {
    assert.equal(db.prepare('pragma quick_check').get().quick_check, 'ok');
    const records = db.prepare("select key from item where key like 'job/%' order by key").all().map(x => x.key);
    const { computers, models, settings, providers } = shell.state;
    const pcs = computers.map(({ id, spec, name, flag }) => ({ id, spec, name, flag }));
    assert(w.secrets.size === 1 && [...w.secrets.values()][0] === key);
    const jobs = tasks().map(({ id, title, brief, finishedAt }) => ({ id, title, brief, finishedAt })).sort((a, b) => a.id.localeCompare(b.id));
    assert.equal(records.length, jobs.length);
    return { pcs, jobs, records, models, settings, mask: providers.find(x => x.id === 'openrouter').key };
  } finally { db.close(); }
}
async function grants() {
  const kept = read('grants.json');
  assert.equal(kept.length, 2);
  const tokens = machines().map(m => m.job.using);
  for (const t of tokens) { assert.equal(await ping(t), 200); assert(kept.some(x => x.hash === sha(t))); }
  return tokens;
}
async function seed() {
  await until(() => shell.state?.providers.length);
  await call('setKey', { provider: 'openrouter', key });
  await until(() => shell.state.providers.some(x => x.state === 'ok'));
  await call('setModel', { role: 'boss', model: 'openrouter:anthropic/claude-sonnet-5.6' });
  await call('setModel', { role: 'hands', model: 'openrouter:moonshotai/kimi-k3.2-flash' });
  await call('setSettings', { theme: 'dark', autoUpdate: false, language: 'en' });
  await call('createComputers', { name: 'Office 1', flag: 'teal', count: 2, spec, image: null });
  await until(on);
  const name = 'Clients.xlsx', path = join(work, name);
  writeFileSync(path, 'Alex Sam Alex\n');
  await call('grant', { id: 'f1', path });
  await call('tell', { text: 'Use the attached list to plan for 20 visiting clients. Order 22 of each item.', files: [{ name, kind: 'sheet', id: 'f1' }], task: null, to: null });
  await until(() => done() === 2 && question());
  w.speed = 0;
  await call('tell', { text: 'Prepare Long draft A', files: [], task: null, to: null });
  await until(() => tasks().length === 4 && machines().some(m => m.job.state === 'working') && starts().length === 5);
  const returned = tasks().find(t => t.title === 'Supply list');
  assert(starts().some(x => x.startsWith('start ' + returned.id + '-2 ')));
  assert.match(readFileSync(join(data, 'tasks', returned.id, 'Supplies.xlsx'), 'utf8'), /Gifts 22/);
  assert.equal(readFileSync(join(data, 'given', 'f1', name), 'utf8'), 'Alex Sam Alex\n');
  for (const m of machines()) { writeFileSync(join(m.keep, 'My files'), 'Saved on ' + m.id); await spend(m.job); }
  if (from === 'second') await call('setSettings', { language: 'en' });
}

try {
  await seed();
  const before = files(), original = snapshot(), ledger = money(), tokens = await grants();
  const old = backend(), prior = keeper(), asked = question().question.text;
  if (mode === 'window') {
    shell.stop();
    const next = await open(to);
    await until(() => next.link === 'incompatible');
    assert.equal(backend().pid, old.pid);
    assert.equal(keeper().pid, prior.pid);
    assert.equal(next.state, null);
    next.stop();
    shell = await open(from);
    await until(() => on() && question());
    assert.deepEqual(snapshot(), original);
    assert.deepEqual(money(), ledger);
    await grants();
    assert.equal(starts().length, 5);
  }
  if (mode === 'kill' || mode === 'control') {
    shell.stop();
    process.kill(old.pid, 'SIGKILL');
    await until(() => { try { process.kill(old.pid, 0); return false; } catch { return true; } });
    process.kill(prior.pid, 0);
  } else await quit();

  shell = await open(to);
  const same = from === to;
  await until(() => on() && tasks().length === 4 && backend().pid !== old.pid && existsSync(join(data, 'machines/keeper.json')) &&
    (same || starts().length >= 7) && machines().every(m => m.state === 'on' && ['working', 'asking'].includes(m.job.state)));
  assert.equal(keeper().pid === prior.pid, same);
  assert.deepEqual(snapshot(), original);
  checkFiles(before);
  assert.deepEqual(money(), ledger);
  // A restored snapshot can arrive before the relay starts listening.
  if (same) {
    const deadline = Date.now() + 15_000;
    for (;;) {
      try { await ping(tokens[0]); break; }
      catch (e) {
        if (e.cause?.code !== 'ECONNREFUSED' || Date.now() > deadline) throw e;
        await sleep(25);
      }
    }
  }
  for (const token of tokens) assert.equal(await ping(token), same ? 200 : 403);
  await grants();
  const active = tasks().filter(t => t.state !== 'done');
  assert.equal(active.length, 2);
  if (!same) for (const t of active) {
    assert.equal(t.redo, 'restarted');
    assert.equal(starts().filter(x => x.startsWith('start ' + t.id + '-2 ')).length, 1);
  }
  w.speed = 30;
  await until(() => question() && done() === 3);
  assert.equal(question().question.text, asked);
  await call('answer', { task: question().id, text: 'Include them' });
  await until(() => done() === 4);
  assert.equal(starts().length, same ? 5 : 7);
  checkFiles(before);
  const end = files(), charges = money();
  assert.deepEqual(charges.slice(0, ledger.length), ledger);
  if (!same) {
    await call('setSettings', { theme: 'light', language: 'zh' });
    await until(() => shell.state.settings.theme === 'light');
    const written = snapshot();
    await quit();
    shell = await open(from);
    await until(() => on() && done() === 4 && machines().every(m => m.state === 'on'));
    assert.deepEqual(snapshot(), written);
    checkFiles(end);
    assert.deepEqual(money(), charges);
    await call('tell', { text: 'Prepare Restored draft', task: null, to: null, files: [] });
    await until(() => done() === 5);
    checkFiles(end);
    assert.deepEqual(money().slice(0, charges.length), charges);
  }
  await quit();
  console.log('PASS', mode, from, '→', to, 'original entries', ledger.length / 2, 'starts', starts().length);
} catch (e) {
  console.error(shell.state?.computers.map(c => [c.id, c.state, c.why]));
  for (const log of ['backend.log', 'machines/keeper.log']) {
    const path = join(data, log);
    if (existsSync(path)) console.error(readFileSync(path, 'utf8').slice(-900));
  }
  console.error(mode, shell.link, w.log, tasks().map(t => [t.id, t.state, t.redo]));
  throw e;
} finally { shell.stop(); w.close(); provider.closeAllConnections(); provider.close(); }
