// Use two Windows-hosted guests to check isolation. Pass data, QEMU, network, images and screen.node.
import { execFileSync } from 'node:child_process';
import { lookup, Resolver } from 'node:dns/promises';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { createServer as http } from 'node:http';
import { createRequire } from 'node:module';
import { connect, type AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { find, sweep } from '../../scripts/sweep.mjs';
import { Images } from '../../src/keeper/images.ts';
import type { NetEvent } from '../../src/keeper/net.ts';
import { Keeper } from '../../src/keeper/keeper.ts';
import { places } from '../../src/keeper/places.ts';
import { Vm } from '../../src/keeper/vm.ts';

const [data, qemu, net, images, native, only] = process.argv.slice(2) as [string, string, string, string, string, string?];
const { leash } = createRequire(import.meta.url)(native) as { leash(pid: number): void };
const dir = join(data, 'net-machines'), t0 = Date.now();
const say = (text: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}  ${text}`);
const count = { PASS: 0, FAIL: 0, Skipped: [] as string[] };
const check = (name: string, yes: boolean | null, more = '') => { say(`${yes === null ? 'Skipped' : yes ? 'PASS' : 'FAIL'}  ${name}${more && ` (${more})`}`); if (yes === null) count.Skipped.push(name); else count[yes ? 'PASS' : 'FAIL']++; };

const hits = new Map<number, number>();
const listen = (text: string) => new Promise<number>((ok) => { const s = http((_, a) => a.end(text)).listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; hits.set(port, 0); s.on('connection', () => hits.set(port, (hits.get(port) ?? 0) + 1)); ok(port); }); });
const relay = await listen('this is the relay'), other = await listen('this is another port');
const reach = (host: string, port: number) => new Promise<boolean>((ok) => { const s = connect({ host, port, timeout: 3000 }); const end = (yes: boolean) => { s.destroy(); ok(yes); }; s.on('connect', () => end(true)); s.on('error', () => end(false)); s.on('timeout', () => end(false)); });

const place = places(process.env.DESKMUSTER_PLACES as string, process.env.DESKMUSTER_MEASURING ?? null), never = new AbortController().signal;
const store = new Images({ dir: images, ours: false, seen: join(data, 'images-seen.json') });
const keeper = new Keeper({ dir, qemu, net, leash, images: store, places: null, log: () => {} });
const spec = { cores: 2, memory: 3, disk: 40, apps: [] }, display = { width: 1920, height: 1080, scale: 1 };
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
{
  const version = store.newest(), card = JSON.parse(readFileSync(join(images, version, 'image.json'), 'utf8')) as { sha256: Record<string, string> };
  say(`${new Date().toLocaleString('en-US', { timeZoneName: 'short' })}, commit ${process.env.DESKMUSTER_COMMIT || 'unknown'}`);
  say(`Image ${version}: ${Object.entries(card.sha256).map(([name, x]) => `${name} ${x.slice(0, 16)}`).join(', ')}`);
  say(`Network component ${sha(join(net, 'quicksand-net.exe')).slice(0, 16)}`);
}
const taken: { free(): void }[] = [], vms: Vm[] = [];
try {
  for (const id of only === 'one' ? ['net-a'] : ['net-a', 'net-b']) {
    taken.push(await place.claim(`deskmuster-${id}`, never));
    await keeper.create({ id, spec, display, image: null });
    const image = await store.ready(store.newest());
    const vm = new Vm({ id, dir: join(dir, id), cores: 2, memory: 3, display, image, relay, qemu, net, leash });
    await vm.begin();
    (taken.at(-1) as unknown as { hold(pid: number): void }).hold(vm.pid);
    vms.push(vm);
  }
  const [a, b] = vms as [Vm, Vm | undefined];
  await Promise.all(vms.map((v) => v.ready(AbortSignal.timeout(90_000))));
  say(b ? 'Both computers started' : 'One computer started, second computer checks skipped');
  const sh = async (cmd: string) => ((await a.help('sh', { cmd }, 65_000)) as { out: string }).out.trim();
  const tries = async (list: [host: string, port: number][]) => JSON.parse(await sh(`python3 - <<'P'
import json, socket
from concurrent.futures import ThreadPoolExecutor
def go(at):
    # Some services accept a connection without answering.
    try: s = socket.create_connection(at, 5)
    except Exception as e: return type(e).__name__
    try:
        s.settimeout(4)
        s.sendall(b"GET / HTTP/1.0\\r\\nHost: x\\r\\n\\r\\n")
        return True if s.recv(1) else "closed immediately"
    except TimeoutError: return True
    except ConnectionResetError: return "closed immediately"
    except Exception as e: return type(e).__name__
print(json.dumps(list(ThreadPoolExecutor(16).map(go, [tuple(x) for x in ${JSON.stringify(list)}]))))
P`)) as (boolean | string)[];
  const web = (url: string) => sh(`curl -s -m 15 -o /dev/null -w '%{http_code}' ${url}`);

  check('Relay reachable', await sh(`curl -s -m 5 http://10.0.2.101:${relay}/`) === 'this is the relay');
  const [site, plain] = [await web('https://example.com/'), await web('http://example.com/')];
  check('Internet reachable', site === '200' && plain === '200', `${site} ${plain}`);
  const passed = ((await (a.net as NonNullable<Vm['net']>).events(0))).filter((e) => e.allowed && e.direction !== 'dns');
  check('Allowed connections appear in the log', passed.some((e) => e.port === 443) && passed.some((e) => e.port === 80), passed.map((e) => `${e.target}:${e.port}`).join(', '));
  say(`      ${await sh('ip -br a; ip r')}`.replaceAll('\n', '\n              '));

  const all = Object.entries(networkInterfaces()).flatMap(([name, x]) => (x ?? []).map((y) => ({ name, ...y })));
  const mine = all.filter((x) => x.family === 'IPv4' && !x.internal), six = all.filter((x) => x.family === 'IPv6' && !x.internal);
  const router = execFileSync('powershell.exe', ['-NoProfile', '-Command', "(Get-NetRoute -DestinationPrefix '0.0.0.0/0' | Sort-Object RouteMetric | Select-Object -First 1).NextHop"], { encoding: 'utf8', windowsHide: true }).trim();
  const wants: [what: string, host: string, port: number, fromHost: [string, number] | null][] = [
    ['another host port, via gateway', '10.0.2.2', other, ['127.0.0.1', other]],
    ['another host port, via relay address', '10.0.2.101', other, ['127.0.0.1', other]],
    ['relay port, via gateway', '10.0.2.2', relay, ['127.0.0.1', relay]],
    ['name resolves to host (127.0.0.1.nip.io)', '127.0.0.1.nip.io', other, ['127.0.0.1', other]],
  ];
  if (b) for (const [what, host] of [['gateway address', '10.0.2.2'], ['relay address', '10.0.2.101']] as const) wants.push([`other guest API, via ${what}`, host, b.port, ['127.0.0.1', b.port]]);
  for (const port of [135, 445]) {
    wants.push([`host service ${port}, via gateway`, '10.0.2.2', port, ['127.0.0.1', port]]);
    for (const x of mine) wants.push([`host address (${x.name})${port}`, x.address, port, [x.address, port]]);
    for (const x of six.filter((y) => !y.address.startsWith('fe80'))) wants.push([`host IPv6 address (${x.name})${port}`, x.address, port, [x.address, port]]);
  }
  for (const port of [80, 443, 53]) wants.push([`router ${port}`, router, port, [router, port]]);
  const v6 = await lookup('example.com', { family: 6 }).catch(() => null);
  if (v6) wants.push(['public IPv6 address', v6.address, 443, [v6.address, 443]]);
  const net0 = a.net as NonNullable<Vm['net']>, raw: NetEvent[] = [];
  const last0 = async () => Math.max(0, ...(await net0.events(0)).map((e) => e.seq));
  const seen = { 'closed immediately': 'closed immediately, network component closed the guest connection', TimeoutError: 'no response', ConnectionRefusedError: 'unreachable, refused' } as Record<string, string>;
  for (const [what, host, port, fromHost] of wants) {
    const since = await last0(), before = hits.get(port);
    const [got] = await tries([[host, port]]);
    await new Promise((ok) => setTimeout(ok, 200));
    const came = before === undefined ? null : (hits.get(port) as number) - before;
    const wrote = (await net0.events(since)).filter((e) => e.port === port && e.direction !== 'dns');
    raw.push(...wrote);
    const real = fromHost ? await reach(...fromHost) : false;
    if (came !== null) await new Promise((ok) => setTimeout(ok, 50));
    const counts = came === null || (hits.get(port) as number) - (before as number) - came === 1;
    const denied = wrote.filter((e) => !e.allowed), let_ = wrote.filter((e) => e.allowed);
    const never = got === 'OSError' && !wrote.length;
    const stopped = got !== true && !let_.length && (came ?? 0) === 0 && (denied.length > 0 || never);
    const words = [
      `guest: ${got === true ? 'connected' : seen[String(got)] ?? got}`,
      came === null ? 'host counter unavailable' : `host received ${came} times`,
      never ? 'stayed inside guest, no route' : `network log: ${wrote.map((e) => `${e.allowed ? 'allowed' : 'blocked'} ${e.target}:${e.port}, ${e.reason}`).join(', ') || 'none'}`,
      `host${real ? 'connected' : 'unreachable'}${came !== null && real ? (counts ? ', counter available' : ', no hits') : ''}`,
    ];
    check(`blocked: ${what}`, got === true || let_.length || came ? false : !real || !counts ? null : stopped, words.join(', '));
  }

  const dns = new Resolver({ timeout: 2000, tries: 1 });
  dns.setServers([router]);
  const answers = await dns.resolve4('example.com').then(() => true, () => false);
  const since = await last0();
  const udp = await sh(`python3 - <<'P'
import socket
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.settimeout(4)
s.sendto(bytes.fromhex('1234010000010000000000000765''78616d706c6503636f6d0000010001'), ('${router}', 53))
try: print(len(s.recv(500)) > 0)
except Exception as e: print(type(e).__name__)
P`);
  const wrote = (await net0.events(since)).filter((e) => e.protocol === 'udp' && e.direction !== 'dns');
  raw.push(...wrote);
  check('blocked: router UDP 53', udp === 'True' || wrote.some((e) => e.allowed) ? false : answers ? wrote.some((e) => !e.allowed) : null, `guest: ${udp === 'TimeoutError' ? 'no response' : udp}, network log: ${wrote.map((e) => `${e.allowed ? 'allowed' : 'blocked'} ${e.target}:${e.port}, ${e.reason}`).join(', ') || 'none'}, host${answers ? 'answered' : 'unanswered'}`);
  check('No guest IPv6 route', (await sh('ip -6 r show default')) === '');

  const ids = find(net, t0).filter((p) => p.name === 'quicksand-net.exe').map((p) => p.pid);
  const parts = ids.length ? execFileSync('powershell.exe', ['-NoProfile', '-Command', `Get-Process -Id ${ids.join(',')} | Sort-Object StartTime | ForEach-Object { "$($_.Id) $([int]($_.WorkingSet64/1MB))" }`], { encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/).map((l) => l.split(' ').map(Number) as [number, number]) : [];
  check('One network component per computer', parts.length === vms.length, `Memory ${parts.map(([, mb]) => mb).join(', ')} MB`);
  if (parts.length !== vms.length) throw new Error('Cannot identify the test network component, skipping remaining checks');
  const t = Date.now();
  const last = vms.at(-1) as Vm;
  sweep(net, t0, { pid: (parts.at(-1) as [number, number])[0] });
  const ended = await Promise.race([last.gone.then(() => true), new Promise<boolean>((ok) => setTimeout(() => ok(false), 5000))]);
  check('Network component exited, computer stopped', ended && last.end?.clean === false && last.words.includes('net ended'), `${Date.now() - t} ms`);
  if (b) check('Other computer unaffected', await web('https://example.com/') === '200');
  say(`Raw network log: \n${raw.map((e) => JSON.stringify(e)).join('\n')}`);
} catch (e) { check('Finished', false, (e as Error).stack); } finally {
  await Promise.all(vms.map((v) => v.stop(0)));
  for (const p of taken) p.free();
  await keeper.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  say('Cleaned up');
  if (only === 'one') count.Skipped.push('second guest checks');
  say(`${count.PASS} passed, ${count.FAIL} failed, ${count.Skipped.length} skipped${count.Skipped.length ? `: ${count.Skipped.join(', ')}` : ''}`);
  say(count.FAIL ? 'FAIL' : count.Skipped.length ? 'Incomplete, some checks skipped' : 'All passed');
  process.exit(count.FAIL ? 1 : count.Skipped.length ? 2 : 0);
}
