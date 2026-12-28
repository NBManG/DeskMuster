import { adapt, ToolHistory } from './compatible.ts';
import { endpoint, fetchList } from './catalog.ts';
import { probe } from './probe.ts';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ModelId, ProviderId, Spent } from '../../contract/index.ts';
import type { Relay, Used } from './index.ts';
import { Grants } from './grants.ts';
import { Ledger } from './ledger.ts';

export interface Route { provider: ProviderId; upstream: string; usd: { in: number; out: number } | null }
export interface Options {
  ledger: string;
  grants?: string;
  url: (provider: ProviderId) => string | undefined;
  route: (model: ModelId) => Route | undefined;
  houses?: Record<ModelId, string[]>;
  maxOutput?: number;
  listTimeout?: number;
  log?: (row: Record<string, unknown>) => void;
  /** Test runs share a ledger. Include the run ID because task IDs repeat across runs. */
  testing?: { totalUsd: number; copy: string; round?: { name: string; usd: number }; run?: string; keepUsd?: number };
}
export const HOUSES: Record<ModelId, string[]> = { 'openrouter:deepseek/deepseek-v4.1-flash-1214': ['coreweave/fp8'] };

interface Grant { history?: ToolHistory; holder: string; model: ModelId; hash: Buffer; calls: number; usd: number; busy: Set<AbortController>; over: Refusal | null }

const MAX_BODY = 60 * 1024 * 1024;
const FIELDS = ['messages', 'tools', 'tool_choice', 'parallel_tool_calls', 'temperature', 'top_p', 'stop', 'seed', 'reasoning_effort', 'response_format', 'stream'];

class Refusal extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
const OVER: Record<string, Used['over']> = { task_calls_exhausted: 'calls', task_budget_exhausted: 'usd' };
const sha = (text: string) => createHash('sha256').update(text).digest();

export function createRelay(options: Options): Relay {
  const ledger = new Ledger(options.ledger, options.testing?.copy, (what) => { console.error('ledger:', what); });
  const named = (holder: string) => options.testing?.run ? `${options.testing.run}/${holder}` : holder;
  const maxOutput = options.maxOutput ?? 16_000;
  const keys = new Map<ProviderId, string>();
  const grants = new Map<string, Grant>(), saved = new Grants(options.grants);
  let routeFor = options.route;
  function setRoutes(find: Options['route']) {
    routeFor = id => find(id) ?? options.route(id);
    for (const { hash, ...g } of saved.list()) {
      if (!grants.has(g.holder) && routeFor(g.model)) grants.set(g.holder, { ...g, hash: Buffer.from(hash, 'hex'), busy: new Set(), over: null });
    }
  }
  setRoutes(options.route);
  const log = options.log ?? (() => {});
  let left: { at: number; usd: number | null } | null = null;
  let trouble = 'null';
  let credit: { key: string; usd: number | null; at: number } | null = null;
  let proven = '';

  /** Keep the estimate after revocation so an interrupted request can still settle. */
  const last = new Map<string, { model: ModelId; size: number; in: number; out: number; usd: number }>();
  const tell = (now: Parameters<Relay['onTrouble']>[0]) => {
    if (JSON.stringify(now) === trouble) return;
    trouble = JSON.stringify(now);
    relay.onTrouble(now);
  };
  const fine = (provider: ProviderId) => {
    const was = JSON.parse(trouble) as { kind: string; provider?: ProviderId } | null;
    if (was && (was.kind === 'offline' || was.provider === provider)) tell(null);
  };
  const headers = (provider: ProviderId, key: string) => ({ authorization: `Bearer ${key}`, ...(provider === 'anthropic' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : {}) });

  async function remaining(key: string): Promise<{ status: number; usd: number | null }> {
    const answer = await fetch(`${options.url('openrouter')}/key`, { headers: headers('openrouter', key), redirect: 'error', signal: AbortSignal.timeout(20_000) });
    const data = answer.ok ? ((await answer.json()) as { data?: { limit_remaining?: unknown } }).data : undefined;
    const usd = typeof data?.limit_remaining === 'number' ? data.limit_remaining : null;
    if (data) credit = { key, usd, at: Date.now() };
    return { status: answer.status, usd };
  }

  async function check(provider: ProviderId, key = keys.get(provider)): Promise<'ok' | 'bad' | 'offline'> {
    const url = options.url(provider);
    if (!key || !url) return 'bad';
    try {
      let status: number, empty = false;
      if (provider === 'openrouter') { const got = await remaining(key); status = got.status; empty = got.usd !== null && got.usd <= 0; }
      else {
        const list = endpoint(provider, url, key);
        const answer = await fetch(list.url, { headers: list.headers, redirect: 'error', signal: AbortSignal.timeout(20_000) });
        await answer.body?.cancel();
        status = answer.status;
      }
      if (status >= 500 || status === 429 || status === 404 && provider !== 'glm') return 'offline';
      if (empty || [400, 401, 402, 403].includes(status)) return 'bad';
      if (keys.get(provider) === key) fine(provider); else { proven = key; if (trouble.includes('offline')) tell(null); }
      return 'ok';
    } catch { return 'offline'; }
  }

  async function askCredit(after = 60_000): Promise<void> {
    const key = keys.get('openrouter');
    if (!key || credit?.key === key && Date.now() - credit.at < after) return;
    credit = { key, usd: credit?.key === key ? credit.usd : null, at: Date.now() };
    await remaining(key).catch(() => null);
  }

  function find(request: IncomingMessage): Grant {
    const hash = sha((request.headers.authorization ?? '').replace(/^Bearer /, ''));
    for (const grant of grants.values()) if (timingSafeEqual(grant.hash, hash)) return grant;
    throw new Refusal(403, 'bad_token', 'This token is not valid (any more).');
  }

  async function keep(key: string) {
    const least = options.testing?.keepUsd;
    if (least === undefined) return;
    if (!left || Date.now() - left.at > 60_000) {
      const usd = await remaining(key).then((got) => got.usd, () => null);
      if (usd === null && (!left || Date.now() - left.at > 600_000)) throw new Refusal(503, 'quota_unknown', 'The remaining credit could not be read.');
      if (usd !== null) left = { at: Date.now(), usd };
    }
    if (left?.usd != null && left.usd < least) throw new Refusal(402, 'key_nearly_empty', 'The key has too little credit left.');
  }

  function shape(asked: Record<string, unknown>, model: ModelId, route: Route, output: number): Record<string, unknown> {
    const sent: Record<string, unknown> = { model: route.upstream };
    for (const field of FIELDS) if (asked[field] !== undefined) sent[field] = asked[field];
    sent[route.provider === 'openai' ? 'max_completion_tokens' : 'max_tokens'] = output;
    if (route.provider === 'openrouter') {
      const only = (options.houses ?? HOUSES)[model];
      sent.usage = { include: true };
      sent.provider = { data_collection: 'deny', zdr: true, require_parameters: true, ...(only ? { order: only, only, allow_fallbacks: false } : {}),
        ...(route.usd ? { max_price: { prompt: route.usd.in, completion: route.usd.out } } : {}) };
    } else adapt(route.provider, sent);
    return sent;
  }

  async function chat(request: IncomingMessage, response: ServerResponse) {
    const grant = find(request), { holder } = grant;
    const asked = await body(request);
    const route = routeFor(grant.model), trial = holder.startsWith('boss/probe-');
    if (asked.model !== grant.model && asked.model !== route?.upstream) throw new Refusal(403, 'wrong_model', 'This token is only valid for one model.');
    const url = route && options.url(route.provider), key = route && keys.get(route.provider);
    if (!route || !url) throw new Refusal(403, 'wrong_model', 'This model is not known.');
    if (!key) { if (!trial) tell({ kind: 'key', provider: route.provider }); throw new Refusal(424, 'provider_rejected_key', 'There is no key for this provider.'); }
    const output = Math.min(Number(asked.max_completion_tokens ?? asked.max_tokens ?? maxOutput), maxOutput);
    if (!(output > 0)) throw new Refusal(400, 'bad_request', 'Invalid output limit.');
    if (grant.over) throw grant.over;
    const stop = (code: string, message: string): never => { throw grant.over = new Refusal(402, code, message); };
    if (options.testing?.keepUsd !== undefined && route.provider !== 'openrouter') throw new Refusal(403, 'wrong_model', 'The test balance is for OpenRouter only.');
    try { await keep(key); } catch (error) { if (error instanceof Refusal && error.status === 402) grant.over = error; throw error; }

    // Keep the limit check and reservation synchronous so concurrent requests cannot overspend.
    if (['deepseek', 'kimi', 'minimax', 'gemini'].includes(route.provider)) {
      grant.history ??= new ToolHistory();
      grant.history.restore(asked.messages);
    }
    const size = estimate(asked), most = route.usd && (size * route.usd.in + output * route.usd.out) / 1e6;
    const sofar = ledger.of(named(holder)), testing = options.testing;
    if (sofar.calls >= grant.calls) stop('task_calls_exhausted', 'This task has used all its model calls.');
    if (ledger.spent(named(holder)) >= grant.usd) stop('task_budget_exhausted', 'This task has used its model budget.');
    if (grant.busy.size && sofar.usd + (most ?? 0) > grant.usd) throw new Refusal(429, 'busy', 'Wait for the other request to finish.');
    if (testing) {
      if (most === null) throw new Refusal(403, 'wrong_model', 'Tests only use models with a known price.');
      if (ledger.used() + most > testing.totalUsd) stop('total_budget_exhausted', 'The total model budget is used up.');
      if (testing.round && ledger.used(testing.round.name) + most > testing.round.usd) stop('round_budget_exhausted', 'The model budget of this round is used up.');
    }
    const id = randomBytes(9).toString('base64url');
    // Never forward a request without recording its reservation.
    try { ledger.reserve(id, most, named(holder), testing?.round?.name); } catch (error) { console.error('ledger:', error instanceof Error ? error.message : ''); throw new Refusal(507, 'ledger_failed', 'The usage could not be recorded.'); }

    const abort = new AbortController(), began = Date.now(), stream = asked.stream === true;
    grant.busy.add(abort);
    response.on('close', () => { if (!response.writableFinished) abort.abort(); });
    let usd: number | null | undefined, rated = false;
    let facts: Record<string, unknown> = { status: 0 };
    try {
      let answer: Response;
      try {
        answer = await fetch(`${url}/chat/completions`, { method: 'POST', body: JSON.stringify(shape(asked, grant.model, route, output)), signal: abort.signal, redirect: 'error',
          headers: { ...headers(route.provider, key), 'content-type': 'application/json' } });
      } catch (error) { if (!trial && !abort.signal.aborted) tell({ kind: 'offline' }); throw error; }
      facts.status = answer.status;
      const text = await collect(answer, stream && answer.ok ? response : null, partial => {
        const u = lastUsage(partial)?.usage;
        if (u) Object.assign(facts, { in: u.prompt_tokens, out: u.completion_tokens, cached: u.prompt_tokens_details?.cached_tokens });
      });
      const final = stream && answer.ok ? lastUsage(text) : parse(text);
      if (answer.ok) grant.history?.remember(final, stream ? text : undefined);
      const usage = final?.usage;
      if (typeof usage?.cost === 'number' && usage.cost >= 0) usd = usage.cost;
      else if (route.usd && typeof usage?.prompt_tokens === 'number') { rated = true; usd = (usage.prompt_tokens * route.usd.in + (usage.completion_tokens ?? 0) * route.usd.out) / 1e6; }
      else if (answer.status >= 400 && answer.status < 500 && answer.status !== 408) usd = 0;
      facts = { status: answer.status, house: final?.provider ?? null, in: usage?.prompt_tokens ?? null, cached: usage?.prompt_tokens_details?.cached_tokens ?? null,
        ...(usd === 0 && answer.status >= 400 && answer.status < 500 ? { refused: true } : {}), out: usage?.completion_tokens ?? null, reasoning: usage?.completion_tokens_details?.reasoning_tokens ?? null, finish: final?.choices?.[0]?.finish_reason ?? null, ...(rated ? { rated } : {}) };
      if (await rejected(route.provider, key, answer.status)) {
        if (!trial && keys.get(route.provider) === key) tell({ kind: 'key', provider: route.provider });
        throw new Refusal(424, 'provider_rejected_key', 'The model provider rejected the key.');
      }
      if (!trial && answer.ok) fine(route.provider);
      if (answer.ok && typeof usd === 'number' && usage?.prompt_tokens) last.set(named(holder), { model: grant.model, size, in: usage.prompt_tokens, out: usage.completion_tokens ?? 0, usd });
      if (stream && answer.ok) return;
      if (!answer.ok) throw new Refusal(answer.status, 'provider_error', `The model provider answered ${answer.status}.`);
      if (!final || final.error) throw new Refusal(502, 'provider_error', 'The model provider sent an error or something unreadable.');
      send(response, 200, final);
    } catch (error) {
      if (error instanceof Refusal) throw error;
      facts.error = abort.signal.aborted ? 'cancelled' : 'connection';
      throw new Refusal(502, 'provider_unreachable', 'No connection to the model provider.');
    } finally {
      grant.busy.delete(abort);
      if (usd === undefined) {
        const was = last.get(named(holder));
        if (most !== null && route.usd && abort.signal.aborted && was?.model === grant.model) {
          const more = Math.max(0, size - was.size) * Math.min(1, was.in / was.size);
          usd = Math.min(most, Math.max(was.usd, was.out * route.usd.out / 1e6) + more * route.usd.in / 1e6);
          Object.assign(facts, { in: Math.round(was.in + more), out: was.out });
        } else usd = most;
        if (most !== null) facts.estimated = true;
      }
      if (route.provider === 'openrouter') {
        if (credit?.key === key && credit.usd !== null && !facts.estimated) credit.usd -= usd ?? 0;
        void askCredit(facts.estimated ? 60_000 : 600_000);
      }
      // A failed settlement leaves the full reservation in place.
      try { ledger.settle(id, usd, facts); } catch (error) { console.error('ledger:', error instanceof Error ? error.message : ''); }
      log({ holder, ms: Date.now() - began, usd, ...facts });
    }
  }
  /** OpenRouter can also return 403 for filtered content. Check before pausing other tasks. */
  async function rejected(provider: ProviderId, key: string, status: number): Promise<boolean> {
    if (status === 401 || status === 402) return true;
    if (status !== 403) return false;
    if (provider !== 'openrouter') return true;
    const got = await remaining(key).catch(() => null);
    return got !== null && (got.status === 401 || (got.usd !== null && got.usd <= 0));
  }

  const server = createServer((request, response) => {
    const path = `${request.method} ${request.url?.split('?')[0]}`;
    const work = path === 'POST /v1/chat/completions' ? chat(request, response)
      : path === 'GET /v1/models' ? (async () => { send(response, 200, { object: 'list', data: [{ id: find(request).model, object: 'model' }] }); })()
      : Promise.reject(new Refusal(404, 'not_found', 'Unknown route.'));
    work.catch((error: unknown) => {
      const refusal = error instanceof Refusal ? error : new Refusal(500, 'relay_error', 'The relay failed.');
      if (!(error instanceof Refusal)) log({ error: 'relay_error', name: error instanceof Error ? error.name : '' });
      if (response.headersSent) { response.destroy(); return; }
      send(response, refusal.status, { error: { code: refusal.code, message: refusal.message } });
      request.resume();
    });
  });
  server.requestTimeout = 0;
  const bind = (port: number) => new Promise<number>((done, failed) => {
    server.once('error', failed);
    server.listen(port, '127.0.0.1', () => { server.off('error', failed); done((server.address() as AddressInfo).port); });
  });

  const forget = (holder: string) => {
    for (const busy of grants.get(holder)?.busy ?? []) busy.abort();
    grants.delete(holder);
  };
  const revoke = (holder: string) => { forget(holder); saved.drop(holder); };
  const relay: Relay = {
    listen: (port) => bind(port ?? 0).catch((error: NodeJS.ErrnoException) => { if (port && ['EADDRINUSE', 'EACCES'].includes(error.code ?? '')) return bind(0); throw error; }),
    setKey(provider, key) {
      if (!key) { keys.delete(provider); return; }
      keys.set(provider, key);
      if (proven === key) fine(provider);
    },
    check, setRoutes,
    async listModels(provider) {
      const base = options.url(provider);
      return base ? fetchList(provider, base, keys.get(provider), options.listTimeout) : { models: [], error: 'invalid' };
    },
    async probeModel(model, image) {
      const address = server.address(), route = routeFor(model);
      if (!address || typeof address === 'string' || !route || !keys.has(route.provider)) return 'retry';
      const holder = 'boss/probe-' + randomBytes(12).toString('hex');
      const token = relay.issue({ holder, model, calls: 3, usd: 0.05 });
      try { return await probe(address.port, token, route.upstream, image); }
      finally { revoke(holder); }
    },
    issue({ holder, model, calls, usd, keep: keeps = false }) {
      if (!routeFor(model)) throw new Error(`relay: unknown model ${model}`);
      if (!(calls > 0) || !(usd > 0)) throw new Error('relay: limits must be positive');
      const token = `dm-${randomBytes(32).toString('base64url')}`, hash = sha(token);
      if (keeps) { forget(holder); saved.add({ holder, model, calls, usd, hash: hash.toString('hex') }); } else revoke(holder);
      grants.set(holder, { holder, model, calls, usd, hash, busy: new Set(), over: null });
      return token;
    },
    raise(holder, { calls, usd }) {
      const grant = grants.get(holder), kept = saved.list().find((g) => g.holder === holder);
      if (grant) Object.assign(grant, { calls, usd, over: null });
      if (kept) saved.add({ ...kept, calls, usd });
    },
    revoke,
    used(holder) {
      const over = grants.get(holder)?.over;
      return { ...ledger.of(named(holder)), over: over ? OVER[over.code] ?? 'total' : null };
    },
    spent: (holder) => ledger.spending.of(named(holder)),
    day(date) {
      const run = options.testing?.run, all = ledger.spending.day(date);
      return run ? new Map([...all].flatMap(([holder, one]): [string, Spent][] => holder.startsWith(`${run}/`) ? [[holder.slice(run.length + 1), one]] : [])) : all;
    },
    credit: () => credit && credit.key === keys.get('openrouter') ? credit.usd : null,
    askCredit: () => askCredit(),
    kept: () => saved.list().map((g) => g.holder).filter((h) => grants.has(h)),
    onTrouble: () => {},
    close(keeps) {
      for (const holder of [...grants.keys()]) forget(holder);
      if (!keeps) saved.clear();
      server.close();
      server.closeAllConnections();
      setImmediate(() => ledger.close());
    },
  };
  return relay;
}

async function body(request: IncomingMessage): Promise<Record<string, unknown>> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MAX_BODY) throw new Refusal(413, 'too_large', 'Request is too large.');
    parts.push(part);
  }
  const value = parse(Buffer.concat(parts).toString('utf8')) as Record<string, unknown> | undefined;
  if (value && typeof value === 'object' && Array.isArray(value.messages)) return value;
  throw new Refusal(400, 'bad_request', 'Expected a chat completion request.');
}
function estimate(asked: Record<string, unknown>): number {
  let pictures = 0;
  const text = JSON.stringify([asked.messages, asked.tools], (key, value: unknown) => { if (key === 'image_url') { pictures++; return undefined; } return value; });
  return Buffer.byteLength(text) + pictures * 6000;
}
interface Final {
  provider?: string; error?: unknown; choices?: { finish_reason?: string }[];
  usage?: { cost?: unknown; prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number }; completion_tokens_details?: { reasoning_tokens?: number } };
}
function parse(text: string): Final | undefined { try { return JSON.parse(text) as Final; } catch { return undefined; } }
function lastUsage(text: string): Final | undefined {
  let last: Final | undefined;
  for (const line of text.split('\n')) {
    const row = line.startsWith('data:') ? parse(line.slice(5)) : undefined;
    if (row && (row.usage || !last?.usage)) last = { ...last, ...row };
  }
  return last;
}
async function collect(answer: Response, pass: ServerResponse | null, interrupted: (partial: string) => void): Promise<string> {
  const decoder = new TextDecoder();
  let text = '';
  pass?.writeHead(200, { 'content-type': 'text/event-stream' });
  try {
    for await (const part of answer.body ?? []) {
      text += decoder.decode(part, { stream: true });
      if (text.length > MAX_BODY) throw new Error('answer too large');
      pass?.write(part);
    }
  } catch (e) {
    if (pass && text.length <= MAX_BODY) interrupted(text);
    throw e;
  }
  pass?.end();
  return text;
}
function send(response: ServerResponse, status: number, value: unknown) {
  const data = Buffer.from(JSON.stringify(value));
  response.writeHead(status, { 'content-type': 'application/json', 'content-length': data.length }).end(data);
}
