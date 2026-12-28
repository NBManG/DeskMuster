import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { Relay, Used } from '../relay/index.ts';
import { Grants } from '../relay/grants.ts';
import { Spending } from '../relay/spending.ts';

interface Grant { hash: string; model: string; calls: number; usd: number }

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

export class FakeRelay implements Relay {
  onTrouble: Relay['onTrouble'] = () => {};
  readonly #up: string;
  readonly #grants = new Map<string, Grant>();
  readonly #used = new Map<string, Used>();
  readonly #keys = new Map<string, string>();
  readonly #spending = new Spending();
  left: number | null = null;
  #server: Server | null = null;
  readonly #saved: Grants;
  constructor(url: string, grants?: string) { this.#up = url; this.#saved = new Grants(grants); for (const { holder, ...g } of this.#saved.list()) this.#grants.set(holder, g); }

  async listen(port: number | null): Promise<number> {
    const server = createServer((request, response) => {
      const say = (status: number, value: unknown) => { response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value)); };
      void (async () => {
        const parts: Buffer[] = [];
        for await (const part of request) parts.push(part as Buffer);
        const token = (request.headers.authorization ?? '').replace('Bearer ', '');
        const holder = [...this.#grants].find(([, g]) => g.hash === sha(token))?.[0];
        const grant = holder ? this.#grants.get(holder) : undefined;
        const provider = grant?.model.split(':')[0] ?? '';
        if (request.method === 'GET') { if (holder && !this.#keys.has(provider)) { this.onTrouble({ kind: 'key', provider }); say(424, {}); return; } if (holder) this.#spending.add(holder, new Date().toISOString(), 0.004, { in: 1200, cached: 1000, out: 80 }); say(holder ? 200 : 403, {}); return; }
        if (!holder || !grant) { say(403, { error: { code: 'bad_token' } }); return; }
        const used = this.used(holder);
        if (used.calls >= grant.calls) used.over = 'calls'; else if (used.usd >= grant.usd) used.over = 'usd'; else used.over = null;
        this.#used.set(holder, used);
        if (used.over) { say(402, { error: { code: 'over' } }); return; }
        const answer = await fetch(`${this.#up}/model`, { method: 'POST', headers: { authorization: `Bearer ${this.#keys.get(grant.model.split(':')[0] ?? '') ?? ''}` }, body: Buffer.concat(parts) }).catch(() => null);
        used.calls += 1; used.usd += 0.004;
        if (!answer || answer.status === 503) { this.onTrouble({ kind: 'offline' }); say(502, { error: { code: 'provider_unreachable' } }); return; }
        if (answer.status === 401) { this.onTrouble({ kind: 'key', provider: grant.model.split(':')[0] ?? '' }); say(424, { error: { code: 'provider_rejected_key' } }); return; }
        this.#spending.add(holder, new Date().toISOString(), 0.004, { in: 1200, cached: 1000, out: 80 });
        say(answer.status, await answer.json());
      })().catch(() => say(500, {}));
    });
    this.#server = server;
    const on = (at: number) => new Promise<number>((ok, bad) => { server.once('error', bad); server.listen(at, '127.0.0.1', () => { server.off('error', bad); ok((server.address() as { port: number }).port); }); });
    return on(port ?? 0).catch(() => on(0));
  }
  setKey(provider: string, key: string | null): void { if (key) this.#keys.set(provider, key); else this.#keys.delete(provider); }
  async check(provider: string, key = this.#keys.get(provider)): Promise<'ok' | 'bad' | 'offline'> {
    if (!key) return 'bad'; // Wait for credentials before forwarding requests, as the real relay does.
    try { const { status } = await fetch(`${this.#up}/key`, { headers: { authorization: `Bearer ${key}` } }); return status === 200 ? 'ok' : status === 401 ? 'bad' : 'offline'; } catch { return 'offline'; }
  }
  setRoutes(): void {}
  async listModels(): ReturnType<Relay['listModels']> { return { models: [], error: 'offline' as const }; }
  async probeModel(): ReturnType<Relay['probeModel']> { return 'pixels' as const; }
  issue({ holder, keep, ...grant }: Parameters<Relay['issue']>[0]): string { const token = `dm-${randomBytes(24).toString('base64url')}`, hash = sha(token); this.#grants.set(holder, { ...grant, hash }); if (keep) this.#saved.add({ holder, ...grant, hash }); return token; }
  raise(holder: string, most: { calls: number; usd: number }): void {
    const grant = this.#grants.get(holder), kept = this.#saved.list().find((g) => g.holder === holder);
    if (grant) Object.assign(grant, most);
    if (kept) this.#saved.add({ ...kept, ...most });
  }
  revoke(holder: string): void { this.#grants.delete(holder); this.#saved.drop(holder); }
  kept(): string[] { return this.#saved.list().map((g) => g.holder); }
  used(holder: string): Used { return { ...this.#used.get(holder) ?? { calls: 0, usd: 0, unpriced: 0, over: null } }; }
  spend(holder: string, used: Used): void { this.#used.set(holder, used); }
  spent(holder: string) { return this.#spending.of(holder); }
  day(date: string) { return this.#spending.day(date); }
  credit(): number | null { return this.left; }
  async askCredit(): Promise<void> {}
  close(keep: boolean): void { if (!keep) this.#saved.clear(); this.#server?.close(); this.#server?.closeAllConnections(); }
}
