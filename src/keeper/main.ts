/**
 * The backend starts the keeper in a separate process so computers survive backend restarts.
 *   DESKMUSTER_MACHINES   Computer data directory
 *   DESKMUSTER_QEMU       QEMU directory
 *   DESKMUSTER_NET        Network helper directory (net.ts)
 *   DESKMUSTER_PACK       Guest pack directory, defaults to guest-pack beside the network helper
 *   DESKMUSTER_IMAGES     Shared image directory. The private default allows pruning.
 *   DESKMUSTER_PLACES and DESKMUSTER_MEASURING are for development. See places.ts.
 */
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { MachineError } from '../backend/machines/index.ts';
import { KEEPER, keeperPipe, type FromKeeper, type KeeperAddress, type ToKeeper } from '../wire/keeper.ts';
import { passOn } from '../wire/launch.ts';
import { readLines } from '../wire/lines.ts';
import { same, writeWhole } from '../wire/whole.ts';
import { Images } from './images.ts';
import { Keeper } from './keeper.ts';
import { places } from './places.ts';

const need = (name: string): string => { const value = process.env[name]; if (!value) throw new Error(`${name} is not set`); return value; };
const dir = need('DESKMUSTER_MACHINES'), qemu = need('DESKMUSTER_QEMU'), net = need('DESKMUSTER_NET'), shared = process.env.DESKMUSTER_IMAGES;
passOn();

const log = (what: string, id = '', more = '') => console.log(`${new Date().toISOString()} ${what} ${id} ${more}`.trimEnd());
const token = randomBytes(32).toString('hex'), address = join(dir, 'keeper.json');
const friends = new Set<Socket>();
const send = (to: Socket, what: FromKeeper) => { if (!to.destroyed) to.write(JSON.stringify(what) + '\n'); };
/** With no backend, exit after a minute if idle or half an hour if computers are still running. */
const quiet = () => keeper.busy ? 30 * 60_000 : 60_000;
let alone = Date.now(), leaving = false;

const server = createServer((socket) => {
  socket.on('error', () => socket.destroy());
  if (leaving) { socket.destroy(); return; } // Reject new connections so the backend can start a replacement.
  const late = setTimeout(() => { if (!friends.has(socket)) socket.destroy(); }, 3000);
  socket.on('close', () => { clearTimeout(late); if (friends.delete(socket) && !friends.size) keeper.cancelImports(); alone = Date.now(); });
  let old = false;
  readLines(socket, (line) => {
    let said: ToKeeper;
    try { said = JSON.parse(line) as ToKeeper; } catch { socket.destroy(); return; }
    if (!friends.has(socket)) {
      if (!('hello' in said) || !same(said.hello.token, token)) { socket.destroy(); return; }
      old = said.hello.v !== KEEPER;
      friends.add(socket);
      send(socket, { hello: { v: KEEPER, pid: process.pid } });
      return;
    }
    if (!('call' in said) || (old && said.call !== 'close')) return;
    const { id } = said;
    answer(said).then((value) => send(socket, { id, value: value ?? null }), (e: unknown) => {
      const why = e instanceof MachineError ? e.why : 'unknown', detail = e instanceof Error ? e.message.replace(/^machine: [\w-]+ ?/, '') : '';
      if (!(e instanceof MachineError)) log(`${said.call} failed`, '', detail);
      send(socket, { id, why, detail, ...(e instanceof MachineError && e.issue ? { issue: e.issue } : {}) });
    });
  });
});
// Another keeper already owns the pipe.
await new Promise<void>((ok) => { server.once('error', (e: NodeJS.ErrnoException) => { if (e.code !== 'EADDRINUSE' && e.code !== 'EACCES') log('listen', '', e.message); process.exit(0); }); server.listen(keeperPipe(dir), ok); });

const load = createRequire(import.meta.url);
const native = process.platform === 'win32' ? load('../native/screen.node') as { leash(pid: number): void } : { leash: () => {} };
/** Usage reporting is optional. */
const meter = (() => { try { return process.platform === 'win32' ? load('../native/load.node') as { cpu(pid: number): number | null } : null; } catch (e) { log('load.node', '', (e as Error).message); return null; } })();
const keeper = new Keeper({
  dir, qemu, net, log, pack: process.env.DESKMUSTER_PACK ?? join(net, '../guest-pack'), leash: native.leash, ...(meter ? { cpu: meter.cpu } : {}),
  images: new Images({ dir: shared ?? join(dir, '../images'), ours: !shared, seen: join(dir, 'images-seen.json') }),
  places: process.env.DESKMUSTER_PLACES ? places(process.env.DESKMUSTER_PLACES, process.env.DESKMUSTER_MEASURING ?? null) : null,
});
keeper.onChange = (changed) => { for (const f of friends) send(f, { changed }); };
keeper.onClipboard = (id, text) => { for (const f of friends) send(f, { clipboard: { id, text } }); };
writeWhole(address, JSON.stringify({ v: KEEPER, token, pid: process.pid } satisfies KeeperAddress));
log('keeper', '', `pid ${process.pid}`);

async function answer(said: Extract<ToKeeper, { call: string }>): Promise<unknown> {
  switch (said.call) {
    case 'connect': return keeper.connect(...said.args);
    case 'create': return keeper.create(...said.args);
    case 'chooseUser': return keeper.chooseUser(...said.args);
    case 'start': return keeper.start(...said.args);
    case 'shutDown': return keeper.shutDown(said.args[0]);
    case 'remove': return keeper.remove(...said.args);
    case 'joinScreen': return keeper.joinScreen(...said.args);
    case 'setClipboard': return keeper.setClipboard(...said.args);
    case 'typeText': return keeper.typeText(...said.args);
    case 'memory': return keeper.memory();
    case 'load': return keeper.load(...said.args);
    case 'close': return leave('asked');
    default: throw new Error('unknown call');
  }
}
async function leave(why: string): Promise<void> {
  if (!leaving) log('leaving', '', why);
  leaving = true;
  await keeper.close().catch((e: unknown) => log('close failed', '', (e as Error).message));
  // Exit even if cleanup fails. The next backend connection will replace the stale address.
  try { rmSync(address, { force: true, maxRetries: 5, retryDelay: 50 }); } catch (e) { log('address', '', (e as Error).message); }
  setTimeout(() => process.exit(0), 100); // Allow pending replies to flush.
}
setInterval(() => {
  // Exclude time asleep and allow the backend to reconnect after wake.
  if (friends.size || leaving) alone = Date.now();
  else if (Date.now() - alone > quiet()) void leave('alone');
}, 5000);
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => void leave(signal));
