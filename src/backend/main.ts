// The shell starts the backend. Closing a window must not stop its tasks.
import { rmSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Address, Scene } from '../contract/index.ts';
import type { Backend } from './backend.ts';
import { DemoBackend } from './demo/demo.ts';
import { fakeParts } from './fake/index.ts';
import { Door } from './door.ts';
import { keyFrom } from './secrets/from.ts';
import { WindowsSecrets } from './secrets/windows.ts';
import { need, realParts } from './parts.ts';
import { serve } from './server.ts';
import { passOn } from '../wire/launch.ts';


const data = need('DESKMUSTER_DATA');

passOn();
if (await alreadyRunning()) process.exit(0);

declare const __DM_PUBLIC__: boolean;
declare const __DM_LIVE__: boolean;
const supervise = process.env.DESKMUSTER_SUPERVISE === '1';
function real(borrow?: () => Promise<string | null>) {
  return new Door(data, () => ({ data, ...realParts(data, fileURLToPath(new URL('../keeper/main.mjs', import.meta.url))), ...(borrow && { borrow }), supervise }));
}
function keyReader() {
  const from = keyFrom(data);
  return () => from ? WindowsSecrets.borrow(from) : Promise.resolve(null);
}
function development() {
  const borrow = keyReader();
  const which = process.env.DESKMUSTER_BACKEND ?? 'demo';
  if (which === 'real') return real(borrow);
  if (which === 'fake') return new Door(data, () => ({ data, ...fakeParts(need('DESKMUSTER_FAKE'), data), borrow, supervise }));
  return new DemoBackend({ data, media: need('DESKMUSTER_MEDIA'), scene: process.env.DESKMUSTER_SCENE as Scene | undefined, speed: Number(process.env.DESKMUSTER_SPEED ?? 1) });
}
const backend: Backend & { run(): void } = typeof __DM_PUBLIC__ !== 'undefined' && __DM_PUBLIC__ ? real()
  : typeof __DM_LIVE__ !== 'undefined' && __DM_LIVE__ ? real(keyReader()) : development();

const leave = () => {
  // A replacement backend may already own the address file.
  try { if (read().pid === process.pid) rmSync(join(data, 'backend.json')); } catch { /* Already gone. */ }
  process.exit(0);
};
await serve(backend, data, leave);
backend.run();
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => { void backend.close('signal'); leave(); });

function read(): Address { return JSON.parse(readFileSync(join(data, 'backend.json'), 'utf8')) as Address; }

/** When two shells race, keep the first backend. */
async function alreadyRunning(): Promise<boolean> {
  let at: Address;
  try { at = read(); } catch { return false; }
  return new Promise((done) => {
    const socket = connect(at.port, '127.0.0.1');
    const end = (yes: boolean) => { socket.destroy(); done(yes); };
    socket.setTimeout(1000, () => end(false));
    socket.on('error', () => end(false));
    // Do not allow two versions to write to the same store.
    socket.on('connect', () => socket.write(JSON.stringify({ hello: { protocol: at.protocol, token: at.token } }) + '\n'));
    socket.on('data', () => end(true));
    socket.on('close', () => end(false));
  });
}
