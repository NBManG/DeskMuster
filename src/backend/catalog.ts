import type { ModelCatalog, ModelOption, Reply, Role, State, Calls } from '../contract/index.ts';
import { DEFAULT_MODEL, MODELS, PROVIDERS, modelInfo, type ModelInfo } from './models.ts';
import { allowsImages, needsResponses, validName, type Listing } from './relay/catalog.ts';
import type { Relay } from './relay/index.ts';
import type { Verdict } from './relay/probe.ts';

export interface Cache {
  lists: Record<string, Listing[]>;
  manual: string[];
  tested: Record<string, { result: Verdict; item: Listing }>;
}
export const emptyCache = (): Cache => ({ lists: {}, manual: [], tested: {} });
const providerOf = (id: string) => typeof id === 'string' && id.includes(':') ? id.slice(0, id.indexOf(':')) : '';
const known = (id: string) => PROVIDERS.some(p => p.id === id);
const ok = { ok: true } as const;

function option(provider: string, item: Listing, manual: boolean, probe: ModelOption['probe']): ModelOption {
  const { upstream, name, usd } = item, id = provider + ':' + upstream;
  return { id, name, upstream, usd: usd ?? modelInfo(id)?.usd ?? null, manual, probe, boss: true, hands: allowsImages(provider, upstream) && item.hands };
}

export function initialCatalogs(): State['catalogs'] {
  return Object.fromEntries(PROVIDERS.map(({ id }) => [id, {
    loading: false, error: null, models: MODELS.filter(m => m.provider === id).map(m => option(id, { ...m, hands: true }, false, m.id === DEFAULT_MODEL ? m.points : 'unknown')),
  }]));
}

export function editManual(state: State, args: Calls['addModel'] | Calls['removeModel']): Reply {
  const adding = 'name' in args;
  const provider = adding ? args.provider : providerOf(args.model);
  if (!known(provider)) return { ok: false, why: 'no-provider' };
  const catalog = state.catalogs[provider]!;
  const name = adding ? args.name : args.model.slice(provider.length + 1);
  if (!validName(name)) return { ok: false, why: 'model-name' };
  const model = provider + ':' + name, old = catalog.models.find(m => m.id === model);
  if (adding) {
    if (old?.manual) return { ok: true, model };
    if (catalog.models.filter(m => m.manual).length >= 200) return { ok: false, why: 'too-many' };
    const extra = old ?? option(provider, { name, upstream: name, usd: null, hands: true }, true, 'unknown');
    catalog.models = [{ ...extra, manual: true }, ...catalog.models.filter(m => m !== old)];
  } else {
    if (!old?.manual) return { ok: false, why: 'no-model' };
    if (Object.values(state.models).includes(model)) return { ok: false, why: 'model-used' };
    catalog.models = catalog.models.filter(m => m !== old);
    if (modelInfo(model)) catalog.models.push({ ...old, manual: false });
  }
  return adding ? { ok: true, model } : ok;
}

export class Catalog {
  readonly #state: State;
  readonly #relay: Relay;
  readonly #cache: Cache;
  readonly #changed: () => void;
  readonly #loading = new Map<string, symbol>();
  readonly #pending = new Map<string, Promise<Verdict>>();
  readonly #last = new Map<Role, symbol>();

  constructor(state: State, cache: Cache, relay: Relay, changed: () => void) {
    this.#state = state;
    this.#cache = cache;
    this.#relay = relay;
    this.#changed = changed;
    for (const p of state.providers) this.#build(p.id);
    this.choices();
    relay.setRoutes(id => this.find(id));
  }

  find(id: string): ModelInfo | undefined {
    const provider = providerOf(id);
    if (!known(provider)) return;
    const current = this.#state.catalogs[provider]?.models?.find(m => m.id === id);
    const tested = this.#cache.tested[id], builtin = modelInfo(id);
    const item = current ?? tested?.item ?? builtin;
    if (!item) return;
    const { name, upstream, usd } = item;
    const points = tested?.result;
    return { id, name, provider, upstream, usd: usd ?? builtin?.usd ?? null, points: points === 'pixels' || points === 'thousandths' ? points : builtin?.points ?? 'pixels' };
  }

  #build(provider: string, error: ModelCatalog['error'] = this.#state.catalogs[provider]!.error) {
    const { lists, manual, tested } = this.#cache;
    const models = new Map<string, ModelOption>();
    const put = (item: Listing) => {
      const id = provider + ':' + item.upstream;
      if (item.expires && item.expires <= Date.now()) return;
      const probe = this.#pending.has(id) ? 'checking' : tested[id]?.result ?? (id === DEFAULT_MODEL ? 'thousandths' : 'unknown');
      models.set(id, option(provider, item, manual.includes(id), probe));
    };
    const add = (id: string) => {
      if (providerOf(id) !== provider || models.has(id)) return;
      const upstream = id.slice(provider.length + 1);
      const builtin = modelInfo(id);
      put(tested[id]?.item ?? { hands: true, upstream, name: builtin?.name ?? upstream, usd: builtin?.usd ?? null });
    };
    for (const id of manual) add(id);
    const rows = lists[provider] ?? MODELS.filter(m => m.provider === provider).map(m => ({ ...m, hands: true }));
    for (const row of rows) put(row);
    const list = { loading: this.#loading.has(provider), error, models: [...models.values()] };
    this.#state.catalogs = { ...this.#state.catalogs, [provider]: list };
  }

  choices() {
    const { providers, catalogs, models } = this.#state;
    const ready = providers.filter(p => p.state === 'ok').map(p => p.id);
    if (!ready.length) ready.push('openrouter');
    const list = (role: Role) => {
      const selected = this.find(models[role]);
      const items = ready.flatMap(p => catalogs[p]!.models.filter(m => m[role] && m.id.startsWith((selected?.provider ?? p) + ':')).map(({ id, name }) => ({ id, name })));
      if (selected && !items.some(m => m.id === selected.id)) items.unshift({ id: selected.id, name: selected.name });
      return items;
    };
    this.#state.choices = { boss: list('boss'), hands: list('hands') };
  }

  refresh(provider?: string, replace = false): Reply {
    if (provider !== undefined && !known(provider)) return { ok: false, why: 'no-provider' };
    for (const { id, state } of this.#state.providers) {
      if (provider !== undefined && provider !== id || state !== 'ok' && id !== 'openrouter' || this.#loading.has(id) && !replace) continue;
      const task = Symbol();
      this.#loading.set(id, task);
      this.#build(id, null);
      void this.#relay.listModels(id).catch(() => ({ models: [], error: 'offline' as const })).then(({ models, error }) => {
        if (this.#loading.get(id) !== task) return;
        this.#loading.delete(id);
        if (!error && models.length) this.#cache.lists[id] = models;
        this.#build(id, error);
        this.choices();
        this.#changed();
      });
    }
    return ok;
  }

  edit(args: Calls['addModel'] | Calls['removeModel']): Reply {
    const reply = editManual(this.#state, args);
    if (reply.ok) {
      this.#cache.manual = Object.values(this.#state.catalogs).flatMap(c => c.models.filter(m => m.manual).map(m => m.id));
      this.#build('name' in args ? args.provider : providerOf(args.model));
      this.choices();
    }
    return reply;
  }

  async choose({ role, model }: Calls['setModel']): Promise<Reply> {
    const provider = providerOf(model);
    if (!known(provider)) return { ok: false, why: 'no-model' };
    const item = this.#state.catalogs[provider]?.models?.find(m => m.id === model);
    if (!item || role !== 'boss' && role !== 'hands') return { ok: false, why: 'no-model' };
    if (needsResponses(provider, item.upstream)) return { ok: false, why: 'model-router' };
    if (role === 'hands' && !item.hands && item.boss) return { ok: false, why: 'model-vision' };
    const ready = () => this.#state.providers.some(p => p.id === provider && p.state === 'ok');
    if (!ready()) return { ok: false, why: 'model-key' };
    const intent = Symbol();
    this.#last.set(role, intent);
    let result = item.probe;
    if (result === 'unknown' || result === 'retry' || result === 'checking' || result === 'unsupported' || role === 'hands' && result === 'tools') {
      let pending = this.#pending.get(model);
      if (!pending) {
        pending = this.#relay.probeModel(model, item.hands).catch(() => 'retry' as const).then(verdict => {
          this.#pending.delete(model);
          const { name, upstream, usd, hands } = item;
          this.#cache.tested[model] = { result: verdict, item: { name, upstream, usd, hands } };
          this.#build(provider);
          this.choices();
          this.#changed();
          return verdict;
        });
        this.#pending.set(model, pending);
        this.#build(provider);
        this.#changed();
      }
      result = await pending;
    }
    if (this.#last.get(role) !== intent || !ready()) return { ok: false, why: 'not-now' };
    if (result === 'retry') return { ok: false, why: 'model-retry' };
    if (result === 'unsupported') return { ok: false, why: 'model-tools' };
    const current = this.#state.catalogs[provider]!.models.find(m => m.id === model);
    if (!current) return { ok: false, why: 'no-model' };
    if (!current[role] || role === 'hands' && result === 'tools') return { ok: false, why: 'model-vision' };
    this.#state.models = { ...this.#state.models, [role]: model };
    this.choices();
    return ok;
  }
}
