/**
 * Run one Microsoft Quicksand network helper per computer.
 * Allow public IPv4 and the host model relay only. Block other host ports, the LAN, peers and IPv6.
 * Abort startup if the helper fails. Never fall back to unrestricted networking.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { MachineError } from '../backend/machines/index.ts';
import { readLines } from '../wire/lines.ts';

const WINDOWS = process.platform === 'win32';
const SPEAKS = 5;
const GUEST = '10.0.2.15', GATE = '10.0.2.2', NAMES = '10.0.2.3', RELAY = '10.0.2.101';
/**
 * Quicksand provides no DHCP. Let systemd-network-generator create a configuration ahead of the image defaults.
 * Avoid ip= because the Debian initrd would wait for a network device without its driver.
 */
export const ADDRESS = `systemd.set_credential_binary=network.network.05-deskmuster:${Buffer.from(`[Match]\nType=ether\n[Network]\nAddress=${GUEST}/24\nGateway=${GATE}\nDNS=${NAMES}\nLinkLocalAddressing=no\nIPv6AcceptRA=no\n`).toString('base64')}`;

export interface NetEvent { seq: number; direction: string; protocol: string; target: string; port?: number; allowed: boolean; reason: string }
export interface Net {
  /** Port for the QEMU connection. */
  link: number;
  /** Host port forwarded to the guest daemon. */
  api: number;
  /** Relay address as seen by the guest. */
  relay: string;
  gone: Promise<void>;
  /** Test trace of each policy decision before connecting. */
  events(since: number): Promise<NetEvent[]>;
  stop(): void;
}

/** Quicksand blocks private, local and reserved ranges. Also block IPv6 and the host's public addresses. */
export function rules(own: string[]): { action: 'allow' | 'deny'; cidrs: string[] }[] {
  return [{ action: 'deny', cidrs: ['::/0', ...own.filter((a) => !a.includes(':')).map((a) => `${a}/32`)] }, { action: 'allow', cidrs: ['public'] }];
}

/** QEMU disconnects the network before exiting, so the helper may exit first. */
export function onDisconnect(net: Net, child: ChildProcess, lost: () => void): void {
  const running = () => child.exitCode === null && child.signalCode === null;
  void net.gone.then(() => {
    if (running()) setTimeout(() => { if (running()) lost(); }, 250).unref();
  });
}

export async function openNet({ folder, relay, leash, install = false }: { folder: string; relay: number; install?: boolean; leash: (pid: number) => void }): Promise<Net> {
  const own = Object.values(networkInterfaces()).flatMap((all) => (all ?? []).map((a) => a.address));
  // Lab tests can isolate the installer to simulate unreachable package mirrors.
  const unplugged = install && process.env.DESKMUSTER_PLACES && process.env.DESKMUSTER_IMPORT_TEST === 'unplugged';
  const secret = randomBytes(32).toString('hex');
  const child: ChildProcess = spawn(join(folder, WINDOWS ? 'quicksand-net.exe' : 'quicksand-net'), ['-config', '-'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  let left!: () => void;
  const gone = new Promise<void>((ok) => { left = ok; });
  child.on('error', () => left());
  child.on('close', () => left());
  child.stdin?.on('error', () => {});
  const stop = () => { child.stdin?.end(); child.kill(); };
  try {
    if (child.pid === undefined) throw new Error('missing');
    leash(child.pid);
    const ready = new Promise<{ protocol_version: number; qemu_addr: string; control_addr: string; internal_ingress: { host_port: number }[] }>((ok) => { readLines(child.stdout!, (line) => ok(JSON.parse(line) as never)); });
    // Keep stdin open after sending the configuration. EOF stops the helper if the keeper dies.
    child.stdin?.write(`${JSON.stringify({
      qemu_listen: 'tcp:127.0.0.1:0', qemu_expected_parent_pid: process.pid, control_token: secret,
      guest_ip: GUEST, gateway_ip: GATE, dns_ip: NAMES, policy: { egress: unplugged ? [{ action: 'deny', cidrs: ['0.0.0.0/0', '::/0'] }] : rules(own) },
      internal_ingress: install ? [] : [{ id: 'api', host_port: 0, guest_port: 8070 }],
      forwards: install ? [] : [{ id: 'relay', direction: 'guest_to_host', host_port: relay, guest_address: RELAY, guest_port: relay }],
    })}\n`);
    let late: NodeJS.Timeout | undefined;
    const got = await Promise.race([ready, gone.then(() => null), new Promise<null>((ok) => { late = setTimeout(() => ok(null), 10_000); })]).finally(() => clearTimeout(late));
    if (!got) throw new Error('not ready');
    if (got.protocol_version !== SPEAKS) throw new Error(`speaks ${got.protocol_version}`);
    return { link: Number(got.qemu_addr.split(':').at(-1)), api: install ? 0 : (got.internal_ingress[0] as { host_port: number }).host_port, relay: `http://${RELAY}:${relay}`, gone, stop,
      events: async (since) => await (await fetch(`http://${got.control_addr.replace(/^tcp:/, '')}/events?since=${since}`, { headers: { authorization: `Bearer ${secret}` } })).json() as NetEvent[] };
  } catch (e) { stop(); if (install) await gone; throw new MachineError('unknown', `net: ${(e as Error).message}`); }
}
