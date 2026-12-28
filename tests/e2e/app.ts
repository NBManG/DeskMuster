// A fake world runs in a separate process so it survives a renderer or backend crash.
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { _electron, test as base, type ElectronApplication, type Page } from '@playwright/test';
import { closeMine, run } from './sweep.ts';
import { PROTOCOL, type Address, type Calls, type FromBackend, type Scene, type State } from '../../src/contract/index.ts';

if (run() === String(process.pid)) process.on('exit', closeMine);

export interface Running { app: ElectronApplication; ui: ChildProcess; page: Page; data: string }

export interface Options { language?: 'zh' | 'en'; scene?: Scene; speed?: number; data?: string; scale?: number; keepIntro?: boolean; fake?: FakeWorld; supervise?: boolean }

export class FakeWorld {
  readonly dir = mkdtempSync(join(tmpdir(), 'deskmuster-world-'));
  readonly data = join(this.dir, 'data');
  url = '';
  readonly guests: Running[] = [];
  #child!: ChildProcess;
  static async make(): Promise<FakeWorld> {
    const w = new FakeWorld();
    mkdirSync(w.data);
    w.#child = spawn(process.execPath, [join(import.meta.dirname, '../fake/world.ts'), join(w.dir, 'world')], { stdio: ['ignore', 'pipe', 'inherit'] });
    const [line] = await once(createInterface({ input: w.#child.stdout as NodeJS.ReadableStream }), 'line') as [string];
    w.url = (JSON.parse(line) as { url: string }).url;
    return w;
  }
  async ask<T = void>(what: string, ...args: unknown[]): Promise<T> {
    return (await (await fetch(`${this.url}/rpc`, { method: 'POST', body: JSON.stringify({ what, args }) })).json() as { value: T }).value;
  }
  async log(): Promise<string[]> { return (await this.ask<{ log: string[] }>('peek')).log; }
  async end(): Promise<void> { for (const r of this.guests) await shut(r); this.#child.kill(); rmSync(this.dir, { recursive: true, force: true }); }
}

export async function open({ language = 'en', scene, speed = 0, fake, data: before, scale = 1, keepIntro = false, supervise = true }: Options = {}): Promise<Running> {
  const data = before ?? fake?.data ?? mkdtempSync(join(tmpdir(), 'deskmuster-'));
  const { DESKMUSTER_SCENE: _s, ELECTRON_RUN_AS_NODE: _n, ...env } = process.env as Record<string, string>;
  const app = await _electron.launch({
    colorScheme: null,
    args: [join(import.meta.dirname, '../..'), `--force-device-scale-factor=${scale}`, '--ozone-platform=x11'],
    env: { ...env, DESKMUSTER_LANGUAGE: language, DESKMUSTER_DATA: data, DESKMUSTER_SPEED: String(speed), ...(scene ? { DESKMUSTER_SCENE: scene } : {}), ...(fake ? { DESKMUSTER_SUPERVISE: supervise ? '1' : '0', DESKMUSTER_BACKEND: 'fake', DESKMUSTER_FAKE: fake.url } : { DESKMUSTER_BACKEND: 'demo' }) },
  });
  const page = await app.firstWindow();
  await page.locator('.win').waitFor();
  await page.waitForFunction(() => document.fonts.ready.then(() => true));
  if (fake) return { app, ui: app.process(), page, data };
  await page.waitForFunction(() => localStorage.getItem('told-demo'));
  if (!keepIntro && !before) await page.locator('.demo-pop:popover-open').waitFor();
  if (!keepIntro) await page.evaluate(() => document.querySelector<HTMLElement>(':popover-open')?.hidePopover());
  if (!keepIntro) await page.locator('.demo-pop').waitFor({ state: 'hidden' });
  return { app, ui: app.process(), page, data };
}

export async function fullSize(app: ElectronApplication, page: Page): Promise<void> {
  for (let k = 0; k < 10; k++) {
    if (await page.evaluate(() => innerWidth === 1440 && innerHeight === 900)) return;
    if (k === 0) console.log('Restoring half-size window to 1440×900');
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900); });
    await page.waitForTimeout(200);
  }
  throw new Error('Window failed to reach target size');
}

export const address = (data: string): Address => JSON.parse(readFileSync(join(data, 'backend.json'), 'utf8')) as Address;
export const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

export async function talkTo<K extends keyof Calls>(data: string, name?: K, args?: Calls[K]): Promise<State> {
  const { port, token } = address(data);
  return new Promise((done, bad) => {
    const socket = connect(port, '127.0.0.1');
    let kept = '';
    let state = {} as State;
    socket.on('error', bad);
    socket.on('connect', () => socket.write(JSON.stringify({ hello: { protocol: PROTOCOL, token } }) + '\n'));
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      kept += chunk;
      const lines = kept.split('\n');
      kept = lines.pop() ?? '';
      for (const line of lines) {
        const said = JSON.parse(line) as FromBackend;
        if ('update' in said) {
          const first = !state.tasks;
          state = { ...state, ...said.update };
          if (first && name) socket.write(JSON.stringify({ id: 1, call: name, args }) + '\n');
          if (first && !name) { socket.destroy(); done(state); }
        }
        if ('reply' in said) { socket.destroy(); done(state); }
      }
    });
  });
}
export const forward = (data: string, secs: number) => talkTo(data, 'demo', { advance: secs });

export async function shut({ app, ui, data }: Running): Promise<void> {
  const gone = ui.exitCode !== null || ui.signalCode !== null ? null : new Promise((ok) => ui.once('exit', ok));
  const closing = app.close().catch(() => {});
  await gone;
  try { process.kill(address(data).pid); } catch { /* The process may have exited. */ }
  await closing;
  await new Promise((ok) => setTimeout(ok, 100));
  rmSync(data, { recursive: true, force: true });
}

export const test = base.extend<{ start: (o?: Options) => Promise<Running>; fake: FakeWorld }>({
  fake: async ({}, use) => { const w = await FakeWorld.make(); await use(w); await w.end(); },
  start: async ({}, use) => {
    const all: Running[] = [];
    await use(async (o) => { const r = await open(o); (o?.fake?.guests ?? all).push(r); return r; });
    for (const r of all) await shut(r);
  },
});
export { expect } from '@playwright/test';
