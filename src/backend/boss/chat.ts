import { setTimeout as wait } from 'node:timers/promises';

export type Part = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
export type Said = { role: 'system' | 'user'; content: string | Part[] } | { role: 'assistant'; content: string | null; tool_calls: ToolCall[] } | { role: 'tool'; tool_call_id: string; content: string };
export interface ToolCall { id: string; type: 'function'; function: { name: string; arguments: string } }

export interface Line { url: string; token: string; model: string; pace?: number; quick?: boolean }
export interface Tool { name: string; description: string; parameters: Shape }

export class BossError extends Error {
  readonly why: 'unreachable' | 'limit' | 'refused' | 'full' | 'confused';
  readonly status: number;
  constructor(why: BossError['why'], status = 0) { super(`boss: ${why} ${status || ''}`.trim()); this.why = why; this.status = status; }
}

/** Give the model up to two chances to correct an invalid reply. */
export async function ask<T>(line: Line, system: string, content: string | Part[], tool: Tool, check: (args: T) => string | null, signal?: AbortSignal): Promise<T> {
  const talk: Said[] = [{ role: 'system', content: system }, { role: 'user', content }];
  for (let round = 0; round < 3; round++) {
    const call = called(await request(line, talk, [tool], signal), tool.name);
    let wrong: string | null;
    let args: unknown;
    if (!call) wrong = `Call ${tool.name} to answer.`;
    else {
      try { args = JSON.parse(call.function.arguments); } catch { args = undefined; }
      wrong = args === undefined ? 'Invalid JSON arguments. Try again.' : misfit(args, tool.parameters, 'arguments') ?? check(args as T);
    }
    if (!wrong) return args as T;
    if (call) talk.push({ role: 'assistant', content: null, tool_calls: [call] }, { role: 'tool', tool_call_id: call.id, content: wrong });
    else talk.push({ role: 'user', content: wrong });
  }
  throw new BossError('confused');
}

export async function request({ url, token, model, pace = 1, quick }: Line, messages: Said[], tools: Tool[], signal?: AbortSignal): Promise<unknown> {
  for (let again = 0; ; again++) {
    let status = 0, code: unknown;
    try {
      const answer = await fetch(`${url}/chat/completions`, {
        method: 'POST', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(180_000)]) : AbortSignal.timeout(180_000), redirect: 'error',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages, tools: tools.map((tool) => ({ type: 'function', function: tool })), tool_choice: 'required', temperature: 0.2, max_tokens: 12_000, ...(quick && model.includes('deepseek') ? { reasoning_effort: 'none' } : {}) }),
      });
      status = answer.status;
      if (answer.ok) {
        return await answer.json();
      }
      code = ((await answer.json().catch(() => null)) as { error?: { code?: unknown } } | null)?.error?.code;
    } catch (e) {
      if (signal?.aborted) throw e;
      if ((e as Error | null)?.name === 'TimeoutError') throw new BossError('unreachable');
    }
    // Provider errors may echo credentials or request content. Keep only the status.
    if (status === 402) throw new BossError(again ? 'unreachable' : 'limit', status);
    if (code === 'ledger_failed') throw new BossError('full', status);
    if (status >= 400 && status < 500 && ![408, 424, 429].includes(status)) throw new BossError('refused', status);
    if (again >= 2 || status === 424) throw new BossError('unreachable', status);
    await wait(800 * 3 ** again / pace, undefined, { signal });
  }
}

function called(said: unknown, name: string): ToolCall | null {
  const calls = (said as { choices?: { message?: { tool_calls?: unknown } | null }[] } | null)?.choices?.[0]?.message?.tool_calls;
  for (const c of Array.isArray(calls) ? calls as (Partial<ToolCall> | null)[] : []) {
    if (c?.function?.name === name && typeof c.function.arguments === 'string') return { id: typeof c.id === 'string' && c.id ? c.id : 'call', type: 'function', function: { name, arguments: c.function.arguments } };
  }
  return null;
}

export type Shape =
  | { type: 'string'; description?: string; enum?: string[] }
  | { type: 'number' | 'integer' | 'boolean'; description?: string }
  | { type: 'array'; description?: string; items: Shape }
  | { type: 'object'; description?: string; properties: Record<string, Shape>; required: string[]; additionalProperties: false };

export const object = (properties: Record<string, Shape>, required = Object.keys(properties), description?: string): Shape =>
  ({ type: 'object', properties, required, additionalProperties: false, ...(description ? { description } : {}) });

export function misfit(value: unknown, shape: Shape, at: string): string | null {
  if (shape.type === 'array') {
    if (!Array.isArray(value)) return `${at} must be an array.`;
    for (const [i, v] of value.entries()) { const wrong = misfit(v, shape.items, `${at}[${i}]`); if (wrong) return wrong; }
    return null;
  }
  if (shape.type === 'object') {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return `${at} must be an object.`;
    for (const key of shape.required) if ((value as Record<string, unknown>)[key] === undefined) return `${at} is missing ${key}.`;
    for (const [key, v] of Object.entries(value)) {
      const inner = Object.hasOwn(shape.properties, key) ? shape.properties[key] : undefined;
      if (!inner) return `${at} has no field ${key}.`;
      const wrong = misfit(v, inner, `${at}.${key}`);
      if (wrong) return wrong;
    }
    return null;
  }
  if (shape.type === 'integer') return Number.isInteger(value) ? null : `${at} must be an integer.`;
  if (typeof value !== shape.type) return `${at} must have type ${shape.type}.`;
  if (shape.type === 'string' && shape.enum && !shape.enum.includes(value as string)) return `${at} must be one of ${shape.enum.join(', ')}.`;
  return null;
}
