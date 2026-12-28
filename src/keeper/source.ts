/** Require a self-contained disk so the image cannot select other host files. */
import { spawn } from 'node:child_process';
import { open, realpath, stat, type FileHandle } from 'node:fs/promises';
import { extname, toNamespacedPath } from 'node:path';
import { lockScript } from './source-lock.ts';
import { readLines } from '../wire/lines.ts';
import { MachineError, type SetupIssue } from '../backend/machines/index.ts';

export const issue = (code: SetupIssue) => new MachineError('image', '', code);
async function read(f: FileHandle, at: number, n: number): Promise<Buffer> {
  const data = Buffer.alloc(n);
  if (!Number.isSafeInteger(at) || at < 0 || (await f.read(data, 0, n, at)).bytesRead !== n) throw issue('format');
  return data;
}

// Both region tables must identify one metadata region within their declared entries. Ignore unused space.
function entry(table: Buffer, start: number, count: number, id: string) {
  if (!count || start + 32 * count > table.length) throw issue('format');
  const guid = Buffer.from(id, 'hex');
  let found: Buffer | undefined;
  for (let i = start; i < start + count * 32; i += 32) {
    if (!table.subarray(i, i + 16).equals(guid)) continue;
    if (found) throw issue('format');
    found = table.subarray(i, i + 32);
  }
  if (!found) throw issue('format');
  return found;
}

async function format(file: FileHandle, ext: string): Promise<'raw' | 'vdi' | 'qcow2' | 'vhdx' | 'vmdk'> {
  const b = await read(file, 0, 512);
  if (b.toString('hex', 0, 6) === '4c554b53babe') throw issue('encrypted');
  if (ext === '.img') return 'raw';
  if (ext === '.qcow2' && b.readUInt32BE() === 0x514649fb && [2, 3].includes(b.readUInt32BE(4))) {
    if (b.readUInt32BE(32)) throw issue('encrypted');
    if (b.readBigUInt64BE(8) || b.readUInt32BE(16) || b.readUInt32BE(4) === 3 && (b.readUInt32BE(76) & 4)) throw issue('chain');
    return 'qcow2';
  }
  if (ext === '.vdi' && b.readUInt32LE(64) === 0xbeda107f) {
    if (![1, 2].includes(b.readUInt32LE(76))) throw issue('chain');
    return 'vdi';
  }
  if (ext === '.vhdx' && b.toString('latin1', 0, 8) === 'vhdxfile') {
    // A pending log replay could change HasParent in the metadata region.
    for (const h of [65536, 131072]) {
      const header = await read(file, h, 80);
      if (header.subarray(48, 64).some(Boolean)) throw issue('format');
    }
    let first: Buffer | undefined;
    for (const offset of [192, 256]) {
      const table = await read(file, offset * 1024, 65536);
      if (table.toString('latin1', 0, 4) !== 'regi') throw issue('format');
      const region = entry(table, 16, table.readUInt32LE(8), '06a27c8b90479a4bb8fe575f050f886e');
      if (first && !first.equals(region)) throw issue('format');
      first = region;
    }
    if (!first) throw issue('format');
    const at = Number(first.readBigUInt64LE(16)), length = first.readUInt32LE(24);
    const meta = await read(file, at, 65536);
    if (meta.toString('latin1', 0, 8) !== 'metadata') throw issue('format');
    const params = entry(meta, 32, meta.readUInt16LE(10), '3767a1ca36fa434db3b633f0aa44e76b');
    const where = params.readUInt32LE(16);
    if (where < meta.length || where + 8 > length || params.readUInt32LE(20) !== 8) throw issue('format');
    if ((await read(file, at + where, 8)).readUInt32LE(4) & 2) throw issue('chain');
    return 'vhdx';
  }
  if (ext === '.vmdk') {
    // Only accept a single sparse disk with an embedded descriptor. External descriptors can reference arbitrary files.
    const capacity = b.readBigUInt64LE(12);
    // A zero capacity makes QEMU follow the descriptor. Reject it before reading the descriptor.
    if (b.toString('latin1', 0, 4) !== 'KDMV' || !capacity) throw issue('chain');
    const start = Number(b.readBigUInt64LE(28)) * 512, size = Number(b.readBigUInt64LE(36)) * 512;
    if (!start || !size || size > 1024 * 1024) throw issue('format');
    const desc = (await read(file, start, size)).toString('latin1').split('\0')[0]!;
    const lines = desc.split(/\r\n?|\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
    const one = (pattern: RegExp) => {
      const matches = lines.filter((s) => pattern.test(s));
      if (matches.length !== 1) throw issue('chain');
      return matches[0]!;
    };
    if (!/^createType\s*=\s*"(monolithicSparse|streamOptimized)"$/.test(one(/^createType\b/i))
      || !/^parentCID\s*=\s*ffffffff$/i.test(one(/^parentCID\b/i)) || /parentFileNameHint/i.test(desc)) throw issue('chain');
    // A renamed disk can still list its previous basename. Reject any directory components.
    const extent = /^RW\s+(\d{1,20})\s+SPARSE\s+"([^"\\/:]+\.vmdk)"$/i.exec(one(/^(?:RW|RDONLY|NOACCESS)\b/i));
    if (!extent || BigInt(extent[1]!) !== capacity) throw issue('chain');
    return 'vmdk';
  }
  throw issue('format');
}

// Node normally permits concurrent writes. On Windows, share only for reading until QEMU exits.
interface Lock { path: string; release(): Promise<void>; alive(): boolean }
function hold(path: string, stop: AbortSignal, leash: (pid: number) => void, lost: () => void): Promise<Lock> {
  if (process.platform !== 'win32') return Promise.resolve({ path, release: async () => {}, alive: () => true });
  const alias = /[^ -~]/.test(path) || path.length >= 240;
  return new Promise((ok, no) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NoLogo', '-NonInteractive', '-EncodedCommand', Buffer.from(lockScript, 'utf16le').toString('base64')],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const cancel = () => { child.kill(); };
    const late = setTimeout(cancel, 15_000);
    let locked = false;
    stop.addEventListener('abort', cancel, { once: true });
    child.stdin.on('error', () => {});
    child.once('error', () => no(issue('busy')));
    const closed = new Promise<void>(resolve => child.once('close', () => {
      clearTimeout(late);
      stop.removeEventListener('abort', cancel);
      if (locked) lost();
      no(issue('busy'));
      resolve();
    }));
    readLines(child.stdout, (line) => {
      const name = line.trim();
      if (alias ? !/^dm-image-[a-f0-9]{32}$/.test(name) : name !== 'ready') {
        no(issue(name === 'path' ? 'path' : 'busy'));
        cancel();
        return;
      }
      clearTimeout(late);
      // Even on cancellation, keep the lock until QEMU exits.
      stop.removeEventListener('abort', cancel);
      locked = true;
      ok({
        path: alias ? '\\\\?\\' + name : path,
        alive: () => locked && child.exitCode === null && child.signalCode === null,
        release: () => { locked = false; child.stdin.end(); return closed; },
      });
    });
    try { if (child.pid) leash(child.pid); } catch { cancel(); return; }
    child.stdin.write(Buffer.from(alias ? toNamespacedPath(path) : path).toString('base64') + '\n');
  });
}

export async function source(path: string, stop: AbortSignal, leash: (pid: number) => void, lost = () => {}) {
  let lock: Lock | undefined;
  try {
    path = await realpath(path);
    const before = await stat(path, { bigint: true });
    if (!before.isFile()) throw issue('format');
    stop.throwIfAborted();
    lock = await hold(path, stop, leash, lost);
    const held = lock;
    const check = (now: typeof before | null) => {
      if (!held.alive() || !now || now.dev !== before.dev || now.ino !== before.ino || now.size !== before.size || now.mtimeNs !== before.mtimeNs) throw issue('changed');
    };
    // Verify the volume and full file ID before inspecting the format through the alias QEMU will use.
    const file = await open(held.path, 'r');
    try {
      check(await file.stat({ bigint: true }));
      const driver = await format(file, extname(path).toLowerCase());
      const verify = async () => {
        check(await stat(path, { bigint: true }).catch(() => null));
        if (held.path !== path) check(await stat(held.path, { bigint: true }).catch(() => null));
      };
      return { driver, path: held.path, verify, release: held.release };
    } finally { await file.close(); }
  } catch (e) {
    await lock?.release();
    if (stop.aborted) throw stop.reason;
    if (e instanceof MachineError) throw e;
    throw issue((e as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'busy');
  }
}
