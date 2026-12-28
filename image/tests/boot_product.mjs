/**
 * Boot a computer twice with a mock model. Check take over, clipboard, hand back and cleanup.
 *   ELECTRON_RUN_AS_NODE=1 DeskMuster.exe boot_product.mjs <backend main.mjs> <new data directory>
 * Build the backend with tests/windows/live/build.ts. Set DESKMUSTER_QEMU, DESKMUSTER_NET, DESKMUSTER_IMAGES, DESKMUSTER_PLACES and DESKMUSTER_MEASURING.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { clearTimeout } from 'node:timers';

const [backend, data] = process.argv.slice(2), t0 = Date.now();
mkdirSync(data);                                 // Require a fresh directory
const say = (text) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}  ${text}`);
const check = (name, yes, more = '') => { say(`${yes ? 'PASS' : 'FAIL'}  ${name}${more && `(${more})`}`); if (!yes) process.exitCode = 1; return yes; };
const rest = (ms) => new Promise((ok) => setTimeout(ok, ms));
const until = async (yes, ms) => { for (const end = Date.now() + ms; !yes() && Date.now() < end;) await rest(50); return Boolean(yes()); };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

const log = openSync(join(data, 'backend.log'), 'a'), back = spawn(process.execPath, [backend], { stdio: ['ignore', log, log], windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DESKMUSTER_DATA: data } });
let state = {}, next = 1, socket, rows = '';
const waiting = new Map(), pc = () => state.computers?.[0], pid = () => pc()?.screen?.pid;
const call = (name, args, limit = 60_000) => new Promise((ok) => { const id = next++, late = setTimeout(() => ok({ ok: false, why: 'no answer' }), limit); waiting.set(id, (r) => { clearTimeout(late); ok(r); }); socket.write(JSON.stringify({ id, call: name, args }) + '\n'); });
const must = async (name, args) => { const t = Date.now(), r = await call(name, args); if (!check(name, r.ok, `${r.why ?? ''} ${Date.now() - t} ms`.trim())) throw new Error(name); };
try {
  if (!await until(() => existsSync(join(data, 'backend.json')), 15_000)) throw new Error('backend did not start');
  const at = JSON.parse(readFileSync(join(data, 'backend.json'), 'utf8'));
  socket = connect(at.port, '127.0.0.1', () => socket.write(JSON.stringify({ hello: { protocol: at.protocol, token: at.token } }) + '\n'));
  socket.setEncoding('utf8'); socket.on('error', () => {});
  socket.on('data', (d) => { rows += d; for (let i; (i = rows.indexOf('\n')) >= 0; rows = rows.slice(i + 1)) { const m = JSON.parse(rows.slice(0, i)); if (m.update) state = { ...state, ...m.update }; else if ('reply' in m) waiting.get(m.id)?.(m.reply); } });
  await until(() => state.computers, 10_000);
  await must('createComputers', { name: 'Image test', flag: 'teal', count: 1, spec: { cores: 2, memory: 3, disk: 40, apps: [] }, image: null });
  // Allow time for the keeper to wait for a free slot.
  if (!check('boot', await until(() => pc()?.state === 'on' || pc()?.state === 'failed', 180_000) && pc().state === 'on', pc()?.why ?? '')) throw new Error('boot');
  const id = pc().id, first = pid();
  await must('takeOver', { computer: id });
  check('user took over', await until(() => pc().control === 'you', 5000));
  await must('setClipboard', { computer: id, text: 'clipboard sample' });
  await must('handBack', { computer: id });
  check('hand back to AI', await until(() => pc().control !== 'you', 5000));
  await must('shutDown', { computer: id });
  check('shutdown and QEMU exit', await until(() => pc().state === 'off' && !alive(first), 40_000));
  let again; for (const end = Date.now() + 15_000; !(again = await call('start', { computer: id })).ok && Date.now() < end;) await rest(200);
  check('restart', again.ok && await until(() => pc().state === 'on' && pid() !== first, 90_000)); const second = pid();
  await must('shutDown', { computer: id }); await until(() => pc().state === 'off' && !alive(second), 40_000);
  await must('remove', { computer: id });
  check('delete', await until(() => state.computers.length === 0 && !alive(second), 20_000));
} catch (e) { check('complete run', false, e.message); }
if (socket) await call('quit', {}, 60_000);
check('backend exit', await until(() => back.exitCode !== null, 20_000)); if (back.exitCode === null) back.kill();
process.exit();
