/** Follow at most five redirects. Verify signatures, lengths and digests locally. */
import { createHash } from 'node:crypto';
import { createReadStream, statfsSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { get as http, type IncomingMessage } from 'node:http';
import { get as https } from 'node:https';
import { setTimeout as wait } from 'node:timers/promises';
import { allowed, asset, check, MAX_JSON, type Digest, type Feed } from './manifest.ts';

export function available(folder: string) {
  const { bavail, bsize } = statfsSync(folder);
  return bavail * bsize;
}

class Interrupted extends Error {}

/** Back off for 1, 2, 4 and 8 seconds. A repeated prefix is not progress. */
async function retry<T>(feed: Feed, stop: AbortSignal, work: () => Promise<T>, position = () => 0): Promise<T> {
  let farthest = position(), misses = 0;
  for (;;) {
    stop.throwIfAborted();
    try { return await work(); }
    catch (e) {
      if (!(e instanceof Interrupted)) throw e;
      if (position() > farthest) { farthest = position(); misses = 0; }
      else if (++misses >= 5) throw e;
      await wait((feed.retryMs ?? 1000) * 2 ** Math.max(0, misses - 1), undefined, { signal: stop });
    }
  }
}

function request(url: URL, timeout: number, stop: AbortSignal, from: number) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    const req = (url.protocol === 'https:' ? https : http)(url, {
      signal: stop, headers: from ? { Range: 'bytes=' + from + '-' } : {},
    }, res => { clearTimeout(timer); resolve(res); });
    const late = () => req.destroy(new Interrupted('timeout'));
    const timer = setTimeout(late, timeout);
    req.setTimeout(timeout, late);
    req.on('error', e => { clearTimeout(timer); reject(new Interrupted(e.message)); });
  });
}

export function redirect(from: URL, location: string) {
  const to = new URL(location, from);
  if (to.protocol !== from.protocol || !allowed(to)) throw new Error('redirect');
  return to;
}

async function get(feed: Feed, name: string, stop: AbortSignal, from = 0) {
  let url = new URL(name, feed.url);
  if (!allowed(url)) throw new Error('url');
  for (let hops = 0; ; hops++) {
    const res = await request(url, feed.timeout ?? 30_000, stop, from);
    const status = res.statusCode ?? 0;
    if (status === 200 || (from && status === 206)) return res;
    res.destroy();
    if (status >= 500 && status < 600) throw new Interrupted('HTTP ' + status);
    if (hops >= 5 || ![301, 302, 303, 307, 308].includes(status) || !res.headers.location) throw new Error('HTTP ' + status);
    url = redirect(url, res.headers.location);
  }
}

async function* body(res: IncomingMessage) {
  try { for await (const chunk of res) yield chunk as Buffer; }
  catch { throw new Interrupted('stream'); }
}

export function manifest(feed: Feed, name: string, stop: AbortSignal) {
  return retry(feed, stop, async () => {
    const res = await get(feed, asset(feed, name), stop);
    let size = 0;
    const parts: Buffer[] = [];
    for await (const bytes of body(res)) {
      size += bytes.length;
      if (size > MAX_JSON) throw new Error('manifest too large');
      parts.push(bytes);
    }
    const raw = Buffer.concat(parts).toString('utf8');
    return { raw, card: check(feed, raw) };
  });
}

export async function length(path: string) {
  try { return (await stat(path)).size; } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 0; throw e; }
}
export async function valid(path: string, expected: Digest, stop?: AbortSignal, offset?: number) {
  const start = offset ?? 0;
  if (offset === undefined && await length(path) !== expected.size) return false;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { start, end: start + expected.size - 1, highWaterMark: 1 << 20, signal: stop })) hash.update(chunk as Buffer);
  return hash.digest('hex') === expected.sha256;
}

/** Verify existing chunks and write directly to the staging file to avoid a second copy. */
export async function download(feed: Feed, name: string, path: string, expected: Digest, start: number, stop: AbortSignal, progress: (done: number) => void) {
  const size = expected.size;
  const have = Math.max(0, Math.min(size, await length(path) - start));
  const file = await open(path, await length(path) ? 'r+' : 'w');
  try {
    if (have === size && await valid(path, expected, stop, start)) { await file.sync(); progress(size); return; }
    for (let attempt = 0; attempt < 3; attempt++) {
      let done = !attempt && have !== size ? have : 0;
      await retry(feed, stop, async () => {
        if (done === size) return;
        const res = await get(feed, name, stop, done);
        if (res.statusCode === 200) done = 0;
        else if (res.headers['content-range'] !== `bytes ${done}-${size - 1}/${size}`) {
          res.destroy(); throw new Error('range');
        }
        for await (const bytes of body(res)) {
          if (done + bytes.length > size) throw new Error('large response');
          let written = 0;
          while (written < bytes.length) {
            const { bytesWritten } = await file.write(bytes, written, bytes.length - written, start + done + written);
            if (!bytesWritten) throw new Error('short write');
            written += bytesWritten;
          }
          done += bytes.length;
          progress(done);
        }
        if (done !== size) throw new Interrupted('short response');
      }, () => done);
      if (await valid(path, expected, stop, start)) { await file.sync(); return; }
    }
    throw new Error('digest');
  } finally { await file.close(); }
}
