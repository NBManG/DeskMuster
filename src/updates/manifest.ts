import { createPublicKey, verify } from 'node:crypto';

export interface Feed { url: string; key: string; version: string; timeout?: number; retryMs?: number; github?: boolean; localTest?: boolean; localImage?: { version: string; sha256: string } }
declare const __DM_RELEASE__: Feed | null;
export const feed = typeof __DM_RELEASE__ === 'undefined' ? null : __DM_RELEASE__;

export interface Digest { size: number; sha256: string }
export interface Asset extends Digest { name: string; parts: Digest[] }
export interface Release { v: 1; version: string; installer: Digest; image: { version: string; source?: string; files: Asset[] } }
export const files = ['base.qcow2', 'vmlinuz', 'initrd.img', 'image.json'];
export const piece = (version: string, name: string, n: number) => `${version}-${name}-${n}`;
export const setup = (version: string) => `DeskMuster-${version}-setup.exe`;
// Only latest.json follows the latest tag. Pin all payloads to a signed release.
export function asset(feed: Feed, name: string, version = feed.version) {
  if (!feed.github) return name;
  if (name === 'latest.json') return 'latest/download/latest.json';
  compare(version, version);
  return 'download/v' + version + '/' + name;
}
export const MAX_JSON = 1 << 20;

export function compare(a: string, b: string): number {
  const parts = (s: string) => {
    if (!/^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(s)) throw new Error('version');
    return s.split('.').map(Number);
  };
  const x = parts(a), y = parts(b);
  for (let n = 0; n < 3; n++) if (x[n] !== y[n]) return x[n]! - y[n]!;
  return 0;
}

export function allowed(url: URL): boolean {
  return !url.username && !url.password && (url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)));
}

export function configure(address: string, key: string, version: string): Feed {
  const url = new URL(address);
  if (!allowed(url) || url.search || url.hash) throw new Error('release url');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  const publicKey = createPublicKey(key);
  if (!key.startsWith('-----BEGIN PUBLIC KEY-----') || publicKey.asymmetricKeyType !== 'ed25519') throw new Error('Ed25519 public key required');
  compare(version, version);
  return { url: url.href, key: publicKey.export({ type: 'spki', format: 'pem' }).toString(), version };
}

/** Verify the signature before parsing the body. The client supplies all paths. */
export function check(from: Feed, raw: string): Release {
  if (Buffer.byteLength(raw) > MAX_JSON) throw new Error('large manifest');
  const { body, signature } = JSON.parse(raw) as { body: string; signature: string };
  const publicKey = createPublicKey(from.key);
  if (typeof body !== 'string' || typeof signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(signature)
      || publicKey.asymmetricKeyType !== 'ed25519' || !verify(null, Buffer.from(body), publicKey, Buffer.from(signature, 'base64'))) throw new Error('signature');
  const m = JSON.parse(body) as Release;
  const valid = (item: Digest) => Number.isSafeInteger(item.size) && item.size > 0 && /^[0-9a-f]{64}$/.test(item.sha256);
  compare(m.version, from.version);
  if (m.image.source !== undefined && compare(m.image.source, m.version) >= 0) throw new Error('image release');
  if (m.v !== 1 || !valid(m.installer) || m.installer.size > 2_000_000_000 || !/^[0-9][\w.-]{0,62}\w$/.test(m.image.version)
    || !Array.isArray(m.image.files) || m.image.files.length !== files.length) throw new Error('manifest');
  for (const name of files) {
    const f = m.image.files.find(x => x.name === name);
    if (!f || !valid(f) || f.size > 128 * 2 ** 30 || (name === 'image.json' && f.size > MAX_JSON)
      || !Array.isArray(f.parts) || f.parts.some(p => !valid(p) || p.size > 2_000_000_000)
      || f.parts.reduce((sum, p) => sum + p.size, 0) !== f.size) throw new Error('file');
  }
  return m;
}
