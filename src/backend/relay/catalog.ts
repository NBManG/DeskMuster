import { DEFAULT_MODEL, modelInfo } from '../models.ts';
import type { ModelCatalog, ModelOption } from '../../contract/index.ts';

export type Listing = Pick<ModelOption, 'name' | 'upstream' | 'hands' | 'usd'> & { expires?: number };
export interface ListResult { models: Listing[]; error: ModelCatalog['error'] }
type Entry = Record<string, unknown>;
const record = (v: unknown): v is Entry => !!v && typeof v === 'object' && !Array.isArray(v);
const failed = (error: ModelCatalog['error']): ListResult => ({ models: [], error });
const MAX_BYTES = 4 * 1024 * 1024;

export function validName(id: unknown): id is string {
  return typeof id === 'string' && id.length <= 160 && /^~?[\p{L}\p{N}][\p{L}\p{N}._+:/@-]*$/u.test(id)
    && !id.includes('..') && !id.includes('//') && !/[:/]$|:batch(?:$|:)|^sk-(?:or-|[a-z\d]{16})/i.test(id);
}
export const needsResponses = (provider: string, upstream: string) => provider === 'openai' && /^gpt-6(?:\.[123](?:-|$)|-astra(?:-|$))/i.test(upstream);
export function allowsImages(provider: string, id: string) {
  if (provider === 'deepseek' && /^deepseek-v4-pro(?:-|$)/i.test(id)) return false;
  return provider !== 'glm' || !/^glm-(?:5(?:\.[123])?|4\.[567])(?:$|-(?!flashx?(?:-|$)))/i.test(id);
}

const other = /(?:^|[-/.:_])(?:embeddings?|embed|rerank(?:er)?|whisper|audio|tts|speech|transcribe|dall-e|imagen|imagegen|image-generation|gpt-image|sora|veo|moderation|realtime|batch)(?:$|[-/.:_\d])/i;

function price(raw: unknown): Listing['usd'] {
  if (!record(raw)) return null;
  const per = (n: unknown) => typeof n === 'number' || typeof n === 'string' && n.trim() ? Number((Number(n) * 1e6).toPrecision(12)) : NaN;
  const input = per(raw.prompt), output = per(raw.completion);
  return [input, output].every(n => Number.isFinite(n) && n >= 0) ? { in: input, out: output } : null;
}

// https://openrouter.ai/docs/api/api-reference/models/get-models
function item(provider: string, row: unknown, key: string | undefined): Listing | undefined {
  if (!record(row)) return;
  const gemini = provider === 'gemini', router = provider === 'openrouter';
  const upstream = gemini && typeof row.name === 'string' ? row.name.replace(/^models\//, '') : row.id;
  if (!validName(upstream) || key && upstream.includes(key)) return;
  const label = gemini ? row.displayName : provider === 'anthropic' ? row.display_name : row.name;
  const name = typeof label === 'string' && label.length <= 120 && label.trim()
    && !/[\p{C}\p{Zl}\p{Zp}]/u.test(label) && !(key && label.includes(key)) ? label.trim() : upstream;
  if (!router) {
    if (other.test(upstream) || gemini && Array.isArray(row.supportedGenerationMethods) && !row.supportedGenerationMethods.includes('generateContent')) return;
    if (row.lifecycle === 'retired') return;
    const caps = record(row.capabilities) ? row.capabilities : {};
    const hands = allowsImages(provider, upstream) && row.supports_image_in !== false
      && (!record(caps.image_input) || caps.image_input.supported !== false)
      && (!Array.isArray(row.input_modalities) || row.input_modalities.includes('image'));
    return { upstream, name, hands, usd: null };
  }
  const arch = record(row.architecture) ? row.architecture : {};
  if (!Array.isArray(row.supported_parameters) || !row.supported_parameters.includes('tools')
    || Array.isArray(arch.output_modalities) && !arch.output_modalities.includes('text')) return;
  const expires = typeof row.expiration_date === 'string' ? Date.parse(row.expiration_date) : undefined;
  if (expires !== undefined && !(expires > Date.now())) return;
  return { upstream, name, hands: Array.isArray(arch.input_modalities) && arch.input_modalities.includes('image'), usd: price(row.pricing), ...(expires && { expires }) };
}

// https://aistudio.google.com/api-reference/models/list-models
// https://platform.claude.com/docs/en/api/models/list
// https://developers.openai.com/api/reference/resources/models/methods/list/
// https://api-docs.deepseek.com/api/list-models
// https://platform.kimi.com/docs/api/list-models
// https://platform.minimaxi.com/docs/api-reference/text-openai-api
// https://docs.bigmodel.cn/cn/guide/develop/openai/introduction
export function endpoint(provider: string, base: string, key?: string, cursor?: string) {
  const gemini = provider === 'gemini', claude = provider === 'anthropic';
  const root = gemini ? base.replace(/\/openai\/?$/, '') : provider === 'deepseek' ? base.replace(/\/v1$/, '') : base;
  const url = new URL(root + '/models');
  if (gemini) url.searchParams.set('pageSize', '1000');
  if (claude) url.searchParams.set('limit', '1000');
  if (cursor) url.searchParams.set(gemini ? 'pageToken' : claude ? 'after_id' : 'after', cursor);
  const headers: Record<string, string> = {};
  if (key) {
    if (gemini) headers['x-goog-api-key'] = key;
    else if (claude) { headers['x-api-key'] = key; headers['anthropic-version'] = '2023-06-01'; }
    else headers.authorization = 'Bearer ' + key;
  }
  return { url: url.href, headers };
}

export async function fetchList(provider: string, base: string, key?: string, timeout = 15_000): Promise<ListResult> {
  if (!key && provider !== 'openrouter') return failed('key');
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeout);
  const seen = new Set<string>(), found = new Map<string, Listing>();
  let cursor: string | undefined, left = MAX_BYTES;
  try {
    for (let page = 0; page < 32; page++) {
      const { url, headers } = endpoint(provider, base, key, cursor);
      const res = await fetch(url, { headers, redirect: 'error', signal: controller.signal });
      if (!res.ok) return failed([401,403].includes(res.status) ? 'key' : 'offline');
      const got = await read(res, left);
      if (!got) return failed('invalid');
      left = got.left;
      const data = got.data;
      if (!record(data)) return failed('invalid');
      const rows = provider === 'gemini' ? data.models : data.data;
      if (!Array.isArray(rows)) return failed('invalid');
      for (const row of rows) {
        const model = item(provider, row, key);
        if (model && !found.has(model.upstream)) found.set(model.upstream, model);
        if (found.size > 1500) return failed('invalid');
      }
      const next = provider === 'gemini' ? data.nextPageToken : data.has_more ? data.last_id : undefined;
      if (!next && !data.has_more) {
        if (!found.size) return failed('invalid');
        const pinned = found.get(DEFAULT_MODEL.slice('openrouter:'.length));
        if (provider === 'openrouter' && pinned) await pinnedPrice(pinned, base, controller.signal);
        return { models: [...found.values()], error: null };
      }
      if (typeof next !== 'string' || !next || next.length > 1024 || seen.has(next) || key && next.includes(key)) return failed('invalid');
      seen.add(next);
      cursor = next;
    }
    return failed('invalid');
  } catch (error) {
    return failed(error instanceof SyntaxError ? 'invalid' : 'offline');
  } finally { clearTimeout(timer); controller.abort(); }
}

async function read(res: Response, left: number) {
  if (!res.body || Number(res.headers.get('content-length')) > left) return;
  const chunks: Buffer[] = [];
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    left -= value.byteLength;
    if (left < 0) return;
    chunks.push(Buffer.from(value));
  }
  return { data: JSON.parse(Buffer.concat(chunks).toString()) as unknown, left };
}

// https://openrouter.ai/docs/api/api-reference/endpoints/list-all-endpoints-for-a-model
async function pinnedPrice(item: Listing, base: string, signal: AbortSignal) {
  item.usd = modelInfo(DEFAULT_MODEL)!.usd;
  try {
    const response = await fetch(base + '/models/' + item.upstream + '/endpoints', { redirect: 'error', signal });
    if (!response.ok) return;
    const value = (await read(response, MAX_BYTES))?.data;
    if (!record(value) || !record(value.data) || !Array.isArray(value.data.endpoints)) return;
    const endpoint: unknown = value.data.endpoints.find((v: unknown) => record(v) && v.tag === 'coreweave/fp8');
    if (record(endpoint)) item.usd = price(endpoint.pricing) ?? item.usd;
  } catch { /* Keep the last measured price. */ }
}
