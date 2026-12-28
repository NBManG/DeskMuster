/** The temporary machine uses a virtio serial port for control, with no login terminal. */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, rm } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { MachineError, type Setup, type SetupIssue } from '../backend/machines/index.ts';
import { readLines } from '../wire/lines.ts';
import { onDisconnect, openNet } from './net.ts';
import { bootLog, reason } from './reason.ts';
import { issue, type source } from './source.ts';
import { tool, type Wanted } from './vm.ts';

export interface Import {
  report: (s: Setup) => void;
  choose: ((user: string) => void) | null;
  reserve: (bytes: number) => number;
  stop: AbortController;
  bootMs?: number;
  mirror?: (name: string) => void;
  log?: (message: string) => void;
}
const steps = ['ready', 'system', 'desktop', 'users', 'need', 'install', 'secure', 'done'];
const errors = new Set<SetupIssue>(['encrypted', 'root', 'system', 'desktop', 'account', 'install', 'secure', 'check', 'compat', 'runtime']);
const GB = 2 ** 30;
const STALL_SECONDS = 5 * 60;
const DOWNLOAD_MS = 3 * 60 * 60 * 1000;

/** Only accept answers to pending questions and accounts from the latest list. */
export function conversation(job: Import, disk: number, send: (line: string) => void, wait: (seconds: number, why?: SetupIssue) => void) {
  let at = 0, last = -1, downloadEnd = 0, unpack = false;
  let count = 0;
  const paths: string[] = [];
  return (line: string) => {
    const [tag, ...data] = line.trim().split(' ');
    if (count && tag !== 'removed') {
      job.report({ stage: steps[at] === 'install' ? 'copy' : 'secure', removed: { count, paths: paths.splice(0) } });
      count = 0;
    }
    if (tag === 'fail') {
      if (data[0] === 'network' || data[0] === 'no-disk') throw new MachineError(data[0]);
      throw issue(errors.has(data[0] as SetupIssue) ? data[0] as SetupIssue : 'stopped');
    }
    if ((steps[at] === 'install' || steps[at] === 'done') && (tag === 'unsafe' || tag === 'removed')) {
      const reason = tag === 'unsafe' ? data.shift() : undefined;
      if (data.length !== 1 || !/^(?:[a-f0-9]{2}){1,1024}$/.test(data[0]!)) throw issue('secure');
      const path = Buffer.from(data[0]!, 'hex').toString('utf8');
      if (!/^\/(?:etc|usr|opt|root|var|bin|sbin|lib|lib64)(?:\/|$)/.test(path) || path.split('/').includes('..')
          || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\uFFFD]/u.test(path)) throw issue('secure');
      const stage = steps[at] === 'install' ? 'copy' : 'secure';
      if (tag === 'removed') {
        count++;
        if (paths.length < 3) paths.push(path);
        return false;
      }
      if (reason === 'owner' || reason === 'path' || reason === 'python') job.report({ stage, unsafe: { path, reason } });
      throw issue('secure');
    }
    // Reset the idle timer only when the download reaches a new high. Keep separate limits for total time and unpacking.
    if (steps[at] === 'secure' && !unpack) {
      const left = (downloadEnd - performance.now()) / 1000;
      if (left <= 0) throw issue('download-limit');
      if (tag === 'mirror' && data.length === 1 && ['original', 'debian', 'ubuntu', 'tuna', 'aliyun'].includes(data[0]!)) {
        job.mirror?.(data[0]!);
        return false;
      }
      if (tag === 'download' && data.length === 2 && data.every((s) => /^\d{1,12}$/.test(s))) {
        const done = Number(data[0]), total = Number(data[1]);
        if (done <= last) return false;
        last = done;
        if (done > 0) wait(Math.min(STALL_SECONDS, left), left <= STALL_SECONDS ? 'download-limit' : 'timeout');
        job.report({ stage: 'install', download: { done, total: total >= done ? total : 0 } });
        return false;
      }
      if (tag === 'unpack') {
        unpack = true;
        wait(900);
        job.report({ stage: 'install', unpack });
        return false;
      }
    }
    if (tag !== steps[at++] || job.choose) throw issue('stopped');
    wait(90);
    switch (tag) {
      case 'ready': job.report({ stage: 'system' }); break;
      case 'system': {
        const os = data.join(' ');
        if (!/^[a-zA-Z0-9._-]{1,40}( [a-zA-Z0-9._-]{1,24})?$/.test(os)) throw issue('system');
        job.report({ stage: 'system', os });
        break;
      }
      case 'desktop':
        if (data.length && (data.length !== 1 || data[0] !== 'add')) throw issue('desktop');
        job.report({ stage: 'desktop', addDesktop: !!data.length });
        break;
      case 'users': {
        if (!data.length || data.length > 100 || !data.every((n) => /^[a-z_][a-z0-9_-]{0,31}$/.test(n) && n !== 'root')) throw issue('account');
        const choose = (user: string) => {
          if (!data.includes(user)) throw issue('account');
          job.choose = null;
          job.report({ stage: 'account' });
          send(user);
          wait(180);
        };
        if (data.length === 1) choose(data[0]!);
        else { wait(900); job.choose = choose; job.report({ stage: 'account', users: data }); }
        break;
      }
      case 'need': {
        const bytes = Number(data[0]);
        if (!Number.isSafeInteger(bytes) || bytes <= 0) throw issue('root');
        const target = bytes - disk * GB;
        const lack = target > 0 ? target : job.reserve(bytes);
        if (lack > 0) {
          job.report({ stage: 'copy', short: Math.ceil(lack / GB), host: target <= 0 });
          throw new MachineError('no-disk');
        }
        job.report({ stage: 'copy' });
        send('copy');
        wait(1800);
        break;
      }
      case 'install':
        downloadEnd = performance.now() + DOWNLOAD_MS;
        wait(900); // Mirror selection and package indexes have no byte count yet.
        job.report({ stage: 'install' });
        break;
      case 'secure': job.report({ stage: 'secure' }); wait(300); break;
      case 'done': return true;
    }
    return false;
  };
}

const files = ['install.sh', 'packages.py', 'linuxmint.asc'];
const assets = existsSync(join(import.meta.dirname, 'own')) ? join(import.meta.dirname, 'own') : join(import.meta.dirname, '../../guest/own');
// Pass a complete service as the default unit because the systemd command line accepts only single values.
const unit = `[Unit]
Description=Import desktop
After=systemd-modules-load.service systemd-udev-trigger.service local-fs.target
SuccessAction=poweroff
FailureAction=poweroff
[Service]
Type=oneshot
ExecStartPre=/bin/cp /sys/firmware/qemu_fw_cfg/by_name/opt/dm/install.sh/raw /run/dm-import.sh
ExecStart=/bin/bash /run/dm-import.sh
StandardOutput=journal+console
StandardError=journal+console
TimeoutStartSec=infinity
`;
const run = 'systemd.unit=dm-import.service systemd.set_credential_binary=systemd.extra-unit.dm-import.service:' + Buffer.from(unit).toString('base64');
export function drive(id: 'original' | 'target', driver: Awaited<ReturnType<typeof source>>['driver'], filename: string) {
  const ro = id === 'original';
  return [
    '-blockdev', JSON.stringify({ driver, 'node-name': id, 'read-only': ro, file: { driver: 'file', filename, 'read-only': ro }, ...(ro && ['qcow2', 'vmdk'].includes(driver) ? { backing: null } : {}) }),
    '-device', 'virtio-blk-pci,drive=' + id,
  ];
}

export async function prepare(w: Wanted, src: Pick<Awaited<ReturnType<typeof source>>, 'driver' | 'path'>, disk: number, job: Import, hold: (pid: number) => void, scripts = assets) {
  const { dir, image, qemu, leash } = w;
  const { signal } = job.stop;
  job.report({ stage: 'boot' });
  for (const f of files) await copyFile(join(scripts, f), join(dir, f));
  const net = await openNet({ folder: w.net, relay: 0, leash, install: true }).catch(() => { throw new MachineError('network'); });
  try {
    signal.throwIfAborted();
    // Capture serial output only for synthetic lab disks.
    const serial = scripts !== assets ? 'fixture.log' : process.env.DESKMUSTER_PLACES && ['1', 'unplugged'].includes(process.env.DESKMUSTER_IMPORT_TEST ?? '') ? '../import.log' : null;
    // Forced shutdown can leave a snapshot overlay. Keep it beside the removal marker for cleanup.
    // Use relative paths because QEMU can fail to create overlays under non-ASCII paths.
    const env = { ...process.env, TMP: '.', TEMP: '.', TMPDIR: '.' };
    const child = spawn(tool(qemu, 'qemu-system-x86_64'), [
      '-name', w.id, '-nodefaults', '-machine', 'q35', '-accel', 'whpx', '-cpu', 'host', '-smp', String(w.cores), '-m', String(Math.round(w.memory * 1024)),
      '-L', relative(dir, join(qemu, 'share')), '-kernel', relative(dir, join(image.dir, 'vmlinuz')), '-initrd', relative(dir, join(image.dir, 'initrd.img')),
      '-append', 'root=/dev/vda rw console=tty0 ' + (serial ? 'console=ttyS0 ' : 'quiet loglevel=3 ') + run, '-no-reboot', '-display', 'none',
      ...(serial ? ['-serial', 'file:' + serial] : []),
      '-drive', 'file=' + relative(dir, join(image.dir, 'base.qcow2')).replaceAll(',', ',,') + ',format=qcow2,if=none,id=base,snapshot=on',
      '-device', 'virtio-blk-pci,drive=base', ...drive('original', src.driver, relative(dir, src.path)), ...drive('target', 'qcow2', 'disk.qcow2'),
      '-netdev', 'stream,id=n,server=off,addr.type=inet,addr.host=127.0.0.1,addr.port=' + net.link, '-device', 'virtio-net-pci,netdev=n,romfile=',
      '-device', 'virtio-rng-pci', '-device', 'virtio-serial-pci', '-chardev', 'stdio,id=prep,signal=off', '-device', 'virtserialport,chardev=prep,name=dm.import',
      ...files.flatMap((f) => ['-fw_cfg', 'name=opt/dm/' + f + ',file=' + f]),
    ], { cwd: dir, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let fail: MachineError | undefined, ready = false, done = false, words = '', timer: NodeJS.Timeout;
    const abort = (e: MachineError) => { fail ??= e; child.kill('SIGKILL'); };
    const stop = () => abort(issue('cancelled'));
    const wait = (seconds: number, why: SetupIssue = 'timeout') => {
      clearTimeout(timer);
      timer = setTimeout(() => abort(issue(why)), seconds * 1000);
    };
    const reply = conversation(job, disk, (s) => child.stdin.write(s + '\n'), wait);
    const ended = new Promise<number | null>((ok) => child.once('close', ok));
    child.once('error', (e: NodeJS.ErrnoException) => { words += e.code ?? 'spawn failed'; abort(issue('launch')); });
    child.stdin.on('error', () => abort(issue('stopped')));
    child.stderr.setEncoding('utf8').on('data', (s: string) => { words = (words + s).slice(0, 8192); });
    readLines(child.stdout, (line) => {
      if (fail) return;
      if (line.trim() === 'ready') ready = true;
      try { done = reply(line); } catch (e) { abort(e instanceof MachineError ? e : issue('stopped')); }
    });
    signal.addEventListener('abort', stop, { once: true });
    onDisconnect(net, child, () => { if (!done) abort(new MachineError('network')); });
    wait((job.bootMs ?? 150_000) / 1000);
    try {
      if (child.pid) { leash(child.pid); hold(child.pid); }
      const code = await ended;
      if (scripts !== assets && words) console.log(words);
      if (!ready && words) job.log?.(bootLog(words));
      if (fail) throw fail;
      if (!done || code !== 0) {
        const why = reason(words);
        if (!ready && (why === 'image' || why === 'unknown')) throw issue('launch');
        throw why === 'unknown' ? issue('stopped') : new MachineError(why);
      }
    } finally {
      clearTimeout(timer!);
      job.choose = null;
      signal.removeEventListener('abort', stop);
      if (child.exitCode === null) child.kill('SIGKILL');
      await ended;
    }
  } finally {
    net.stop();
    await net.gone;
    for (const f of files) await rm(join(dir, f), { force: true });
  }
}
