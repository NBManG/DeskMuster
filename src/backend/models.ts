import type { Model, ModelId, ProviderId, Role } from '../contract/index.ts';

export interface ProviderInfo { id: ProviderId; name: string; url: string; tested: boolean }
export const PROVIDERS: ProviderInfo[] = [
  { id: 'openrouter', name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', tested: true },
  { id: 'openai', name: 'OpenAI', url: 'https://api.openai.com/v1', tested: false },
  { id: 'anthropic', name: 'Anthropic', url: 'https://api.anthropic.com/v1', tested: false },
  { id: 'gemini', name: 'Google Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai', tested: false },
  { id: 'deepseek', name: 'DeepSeek', url: 'https://api.deepseek.com/v1', tested: false },
  { id: 'kimi', name: 'Kimi', url: 'https://api.moonshot.cn/v1', tested: false },
  { id: 'minimax', name: 'MiniMax', url: 'https://api.minimax.cn/v1', tested: false },
  { id: 'glm', name: 'GLM', url: 'https://open.bigmodel.cn/api/paas/v4', tested: false },
];

export interface ModelInfo extends Model {
  provider: ProviderId;
  upstream: string;
  /** USD per million tokens, used to reserve the maximum cost before sending a request. */
  usd: { in: number; out: number } | null;
  points: 'pixels' | 'thousandths';
}

const LIST: [name: string, router: string, own: [ProviderId, string], inUsd: number, outUsd: number, points: ModelInfo['points']][] = [
  ['DeepSeek V4.1 Flash', 'deepseek/deepseek-v4.1-flash-1214', ['deepseek', 'deepseek-v4.1-flash-1214'], 0.15, 0.6, 'thousandths'],
  ['Claude Opus 5.6', 'anthropic/claude-opus-5.6', ['anthropic', 'claude-opus-5-6'], 4, 20, 'pixels'],
  ['Claude Sonnet 5.6', 'anthropic/claude-sonnet-5.6', ['anthropic', 'claude-sonnet-5-6'], 2, 10, 'pixels'],
  ['GPT-6.3 Astra', 'openai/gpt-6.3-astra', ['openai', 'gpt-6.3-astra'], 8, 40, 'pixels'],
  ['GPT-6.2 Sol', 'openai/gpt-6.2-sol', ['openai', 'gpt-6.2-sol'], 2, 10, 'pixels'],
  ['Gemini 4 Carbon', 'google/gemini-4-carbon', ['gemini', 'gemini-4-carbon'], 4, 20, 'thousandths'],
  ['Kimi K3.2 Flash', 'moonshotai/kimi-k3.2-flash', ['kimi', 'kimi-k3.2-flash'], 0.3, 1.2, 'pixels'],
  ['MiniMax M4', 'minimax/minimax-m4', ['minimax', 'minimax-m4'], 0.8, 3.1, 'pixels'],
  ['GLM 5.4', 'z-ai/glm-5.4', ['glm', 'glm-5.4'], 1.4, 4.4, 'pixels'],
];

export const MODELS: ModelInfo[] = LIST.flatMap(([name, router, [provider, own], inUsd, outUsd, points]) => [
  { id: `openrouter:${router}`, name, provider: 'openrouter', upstream: router, usd: { in: inUsd, out: outUsd }, points },
  { id: `${provider}:${own}`, name, provider, upstream: own, usd: { in: inUsd, out: outUsd }, points },
]);
export const DEFAULT_MODEL: ModelId = 'openrouter:deepseek/deepseek-v4.1-flash-1214';

export const modelInfo = (id: ModelId): ModelInfo | undefined => MODELS.find((m) => m.id === id);

export function choicesFor(ready: ProviderId[], selected?: Record<Role, ModelId>): Record<Role, Model[]> {
  const from = ready.length ? ready : ['openrouter'];
  const list = (role: Role) => {
    const byName = new Map<string, Model>();
    for (const { id, name, provider } of MODELS) {
      if (from.includes(provider) && (!byName.has(name) || selected?.[role] === id)) byName.set(name, { id, name });
    }
    return [...byName.values()];
  };
  return { boss: list('boss'), hands: list('hands') };
}
