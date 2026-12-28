import { existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { createServer as http } from 'node:http';
import { connect, createServer, type Socket } from 'node:net';
import { basename, join } from 'node:path';

const [tool, here, ...args] = process.argv.slice(2) as [string, string, ...string[]];
const mood = existsSync(join(here, 'mood.txt')) ? readFileSync(join(here, 'mood.txt'), 'utf8').trim() : '';
const die = (words: string): never => { process.stderr.write(words + '\n'); process.exit(1); };
appendFileSync(join(here, 'calls.txt'), `${tool} ${args.join(' ')}\n`);

if (tool === 'qemu-img') {
  if (args[0] === 'create') {
    if (mood === 'full') die('qemu-img: disk.qcow2: Could not write to file: No space left on device');
    writeFileSync('disk.qcow2', 'QFI');
  }
  process.exit(0);
}
if (tool === 'quicksand-net') {
  if (mood === 'no-net') process.exit(1);
  const inside = `deskmuster-api-${process.pid}`;
  process.stdin.setEncoding('utf8').once('data', (line: string) => {
    appendFileSync(join(here, 'net.txt'), line.replace(/"control_token":"[^"]*",/, ''));
    const api = createServer((s) => { const to = connect(`\0${inside}`); s.on('error', () => to.destroy()).pipe(to).on('error', () => s.destroy()).pipe(s); });
    const link = createServer((s) => { s.write(inside); s.on('error', () => {}).on('close', () => process.exit(0)); });
    const at = (s: typeof api) => (s.address() as { port: number }).port;
    api.listen(0, '127.0.0.1', () => link.listen(0, '127.0.0.1', () => {
      process.stdout.write(JSON.stringify({ protocol_version: 5, qemu_addr: `127.0.0.1:${at(link)}`, internal_ingress: [{ host_port: at(api) }] }) + '\n');
    }));
  }).on('end', () => process.exit(0));
  await new Promise(() => {});
}
if (mood === 'no-whpx') die('WHPX: No accelerator found, hr=00000000\nqemu-system-x86_64.exe: -accel whpx: failed to initialize whpx: No space left on device');
if (mood === 'broken') die('qemu-system-x86_64.exe: -drive file=disk.qcow2,if=none,id=d,discard=unmap: Could not open backing file: Image is not in qcow2 format');
if (mood === 'odd') die('qemu-system-x86_64.exe: cannot set up guest memory');
const all = args.join(' ');
const link = connect(Number(/netdev stream,\S*addr\.port=(\d+)/.exec(all)?.[1]), '127.0.0.1');
const inside = await new Promise<string>((ok) => { link.on('data', (d) => ok(String(d))); });
if (all.includes('name=dm.import')) {
  if (!all.includes('if=none,id=base,snapshot=on') || !all.includes('"read-only":true') || all.includes('opt/deskmuster/boot')) die('unexpected import drives');
  if (![process.env.TMP, process.env.TEMP, process.env.TMPDIR].every((folder) => folder === '.')) die('snapshot outside machine');
  if (mood === 'power' || mood === 'installing') writeFileSync('vl.fake', 'snapshot');
  const send = (s: string) => process.stdout.write(s + '\n');
  if (mood === 'path') {
    const json = args[args.indexOf('-blockdev') + 1]!, { file } = JSON.parse(json);
    die(`${here}/qemu-system-x86_64.exe: -blockdev ${json}: Could not open '${file.filename}': The system cannot find the file specified.`);
  }
  if (mood === 'halt') process.exit(1);
  if (mood === 'install-exit') {
    link.destroy();
    setTimeout(() => process.exit(1), 100);
    await new Promise(() => {});
  }
  if (mood === 'hang') await new Promise(() => {});
  send('ready');
  if (mood === 'unsupported') { send('system ubuntu 22.04'); send('fail system'); }
  else {
    send(mood.startsWith('noble') ? 'system ubuntu 24.04' : 'system debian 13');
    send(['gnome', 'headless', 'noble', 'desktop-failed'].includes(mood) ? 'desktop add' : 'desktop');
    if (mood === 'noble-missing') send('fail compat');
    else send(mood === 'users' ? 'users alice bob' : 'users office');
  }
  process.stdin.setEncoding('utf8').on('data', (line: string) => {
    if (line.trim() === 'copy') {
      if (mood === 'old-hook') {
        send('removed ' + Buffer.from('/etc/udev/rules.d/local.rules').toString('hex'));
        send('unsafe path ' + Buffer.from('/etc/pam.d/common-session').toString('hex'));
        return;
      }
      send('install');
      if (mood === 'offline') send('fail network');
      else if (mood === 'power') process.exit(1);
      else if (mood !== 'installing') {
        send(mood === 'noble' ? 'mirror ubuntu' : 'mirror tuna');
        send('download 300000 0');
        send('download 120000000 324000000');
        send('unpack');
        if (mood === 'desktop-failed') { send('fail desktop'); return; }
        if (mood === 'changed-end') writeFileSync(join(here, '..', 'my,disk.img'), 'moved by another app');
        send('secure');
        if (mood === 'sudo') send('fail secure');
        else { send('done'); setTimeout(() => process.exit(0), 30); }
      }
    } else if (line.trim() === (mood === 'users' ? 'bob' : 'office')) send('need ' + (mood === 'small' ? 43 : 5) * 2 ** 30);
    else send('fail account');
  });
  process.stdin.on('end', () => process.exit(3));
  await new Promise(() => {});
}
const boot = JSON.parse(readFileSync(/fw_cfg name=opt\/deskmuster\/boot,file=(\S+)/.exec(all)![1]!, 'utf8')) as { v: number; token: string; model: string };
const packed = /DESKMUSTER_PACKED ([0-9a-f]{16})/.exec(readFileSync(/-initrd (\S+)/.exec(all)![1]!, 'latin1'))?.[1];
if (packed) appendFileSync(join(here, 'packed.txt'), `${packed}\n`);
writeFileSync('serial.log', packed ? `deskmuster-pack: ${mood === 'stale' ? 'old: damaged: daemon.py' : `ok ${packed}, 9 written`}\n` : mood === 'panic' ? '[    1.0] Kernel panic - not syncing: VFS: Unable to mount root fs on vda' : '');

if (mood === 'denied') { writeFileSync('serial.log', 'dm-check-failed 17'); process.exit(1); }
if (['guest-off', 'net-first', 'denied-race'].includes(mood)) {
  console.error('C:\\Users\\sample-name\\qemu.exe: ' + boot.token);
  if (mood === 'guest-off') console.log(JSON.stringify({ event: 'SHUTDOWN', data: { guest: true } }));
  if (mood === 'denied-race') {
    writeFileSync('serial.log', 'old line\n' + '\nstatus'.repeat(50) + '\nC:\\Users\\sample-name\\x /home/other-user/x\nAuthorization: Bearer not-a-real-token\n' + boot.token + '\ndm-check-failed 302\r\n[    6.0] reboot: Power down\n');
  }
  link.destroy();
  setTimeout(() => process.exit(1), mood === 'guest-off' ? 100 : 5000);
  await new Promise(() => {});
}

const helper = createServer((s: Socket) => {
  const tell = (what: object) => s.write(JSON.stringify(what) + '\n');
  setTimeout(() => { if (mood !== 'panic' && mood !== 'slow') tell({ event: 'ready', uptime: 3 }); }, 50);
  s.setEncoding('utf8').on('error', () => {}).on('data', (d: string) => {
    for (const line of d.split('\n')) if (line) {
      const m = JSON.parse(line) as { id: number; op: string; text?: string };
      appendFileSync(join(here, 'helped.txt'), line + '\n');
      if (m.op === 'desk' && mood === 'hold-desk') continue; // wait for the bounded timeout
      if (m.op === 'clip' && mood === 'clipboard') tell({ id: m.id, set: true });
      else if (m.op === 'clip' && mood === 'clip-busy') tell({ id: m.id, error: 'busy' });
      else tell({ id: m.id, ...(m.op === 'verify' ? { verified: mood !== 'unchecked' } : {}), ...(mood === 'old' && m.op === 'desk' ? { error: "ValueError: desk" } : {}) });
      if (m.op === 'text' && m.text === 'copy') tell({ event: 'clip', text: 'guest clipboard' });
    }
  });
});
helper.listen(`\0${/pipe,id=h,path=(\S+)/.exec(all)![1]}`);
let asked = 0;
http((q, a) => {
  if (q.headers.authorization !== `Bearer ${boot.token}`) { a.writeHead(401).end('{}'); return; }
  asked += 1;
  a.setHeader('content-type', 'application/json').end(JSON.stringify({ protocol: mood === 'old-protocol' || (packed && mood === 'new-broken') ? 0 : 1, daemon: packed ? '0.1.0+abc' : '0.1.0', noca: mood === 'old-noca' ? '0.0.1' : '0.0.2',
    services: { computer: true, browser: asked > 1, terminal: true }, model: boot.model, task: { state: 'idle' } }));
}).listen(`\0${inside}`);

const say = (what: object) => process.stdout.write(JSON.stringify(what) + '\r\n');
say({ QMP: { version: {}, capabilities: [] } });
process.stdin.setEncoding('utf8').on('data', (d: string) => {
  for (const line of d.split('\n')) if (line) {
    const m = JSON.parse(line) as { id: number; execute: string; arguments?: object };
    appendFileSync(join(here, 'qmp.txt'), `${basename(process.cwd())} ${m.execute} ${JSON.stringify(m.arguments ?? {})}\n`);
    const stats = { balloon: { 'stat-total-memory': 4 * 2 ** 30, 'stat-available-memory': 2.5 * 2 ** 30 }, 'balloon-odd': { 'stat-total-memory': 4 * 2 ** 30, 'stat-available-memory': 2 ** 64 } }[mood];
    if (m.execute === 'qom-get') say({ id: m.id, return: { stats: stats ?? {}, 'last-update': stats ? 1_800_000_000 : 0 } });
    else say({ id: m.id, return: {} });
    if (m.execute === 'quit') process.exit(0);
    if (m.execute === 'system_powerdown' && mood !== 'deaf') { say({ event: 'SHUTDOWN', data: { guest: true } }); setTimeout(() => process.exit(0), 20); }
  }
});
process.stdin.on('end', () => process.exit(3));
if (mood === 'fills') setTimeout(() => say({ event: 'BLOCK_IO_ERROR', data: { nospace: true } }), 400);
