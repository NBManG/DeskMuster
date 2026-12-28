// Run a real backend against local guest and provider fixtures.
import { office } from './zh/labels.ts';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeParts } from '../../src/backend/fake/index.ts';
import { RealBackend, type Parts } from '../../src/backend/real/real.ts';
import type { Attachment, Task } from '../../src/contract/index.ts';
import { world, type World } from './world.ts';

export const KEY = 'sk-or-v1-test-good-demo';

export class Rig {
  readonly dir = mkdtempSync(join(tmpdir(), 'dm-real-'));
  w!: World;
  b!: RealBackend;
  hands!: Parts['hands'];
  relay!: Parts['relay'];
  more: Partial<Parts> = {};

  static async make(count = 0, more: Partial<Parts> = {}, language: 'en' | 'zh' = 'en'): Promise<Rig> {
    const rig = new Rig();
    rig.more = more;
    rig.w = await world(join(rig.dir, 'world'));
    rig.open();
    if (rig.b.state.settings.language !== language) await rig.b.call('setSettings', { language });
    if (count) {
      await rig.key();
      await rig.until(() => rig.b.state.memory.total > 0);
      await rig.b.call('createComputers', { name: language === 'en' ? 'Office 1' : office, flag: 'teal', count, spec: { cores: 2, memory: 4, disk: 40, apps: [] }, image: null });
      await rig.until(() => rig.b.state.computers.every((c) => c.state === 'on'));
    }
    return rig;
  }
  open(): void { const parts = { ...fakeParts(this.w.url, join(this.dir, 'data')), pace: 20, supervise: true, ...this.more }; this.hands = parts.hands; this.relay = parts.relay; this.b = new RealBackend({ data: join(this.dir, 'data'), ...parts }); this.b.run(); }
  async key(): Promise<void> {
    await this.b.call('setKey', { provider: 'openrouter', key: KEY });
    await this.until(() => this.b.state.providers[0]?.state === 'ok');
  }
  async until(yes: () => boolean, ms = 3000): Promise<void> {
    for (const end = Date.now() + ms; !yes();) {
      if (Date.now() > end) throw new Error(`Timed out waiting for ${yes.toString().slice(0, 160)}\n${JSON.stringify(this.b.state.tasks.map((t) => [t.title, t.state, t.line, t.question?.text]))}\n${JSON.stringify(this.b.state.computers.map((c) => [c.name, c.state, c.control, c.task]))}\n${this.b.state.headline?.text}\n${this.w.log.join('\n')}`);
      await new Promise((ok) => setTimeout(ok, 10));
    }
  }
  tell(text: string, more: { to?: string; task?: string; files?: Attachment[] } = {}) { return this.b.call('tell', { text, to: more.to ?? null, task: more.task ?? null, files: more.files ?? [] }); }
  file(name: string, text = 'Alex Sam Alex'): Attachment { const path = join(this.dir, name); writeFileSync(path, text); this.b.grant('file-1', path); return { id: 'file-1', name, kind: 'sheet' }; }
  task(title: string): Task | undefined { return this.b.state.tasks.find((t) => t.title.includes(title)); }
  async add(text: string, title: string): Promise<Task> { await this.tell(text); await this.until(() => this.task(title) !== undefined); return this.task(title) as Task; }
  is(title: string, state: Task['state']): () => boolean { return () => this.task(title)?.state === state; }
  async crash(): Promise<void> { await this.b.close('signal'); }
  async end(): Promise<void> { await this.b.close('signal'); this.w.close(); rmSync(this.dir, { recursive: true, force: true }); }
}
