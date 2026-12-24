import type { ProviderAdapter } from './baseProvider';
import type { Model } from '../types';
import { fetchJson, freePrice, streamChat } from './openAICompatible';
import { ModelCatalog } from '../catalog/modelCatalog';
export class Llm7Adapter implements ProviderAdapter {
  readonly id = 'llm7'; readonly label = 'LLM7.io'; readonly requiresKey = false;
  readonly status = 'Anonymous access may be available; only models with explicit zero pricing are shown. Service routing and quotas can change.';
  async discover(key: string | undefined, signal: AbortSignal): Promise<Model[]> {
    const result = await fetchJson('https://api.llm7.io/v1/models', key, signal);
    if (!Array.isArray(result.data)) return [];
    const catalog = new ModelCatalog();
    return result.data.filter((m: any) => typeof m.id === 'string' && catalog.matches('llm7', m.id, m.name) && m.model_type === 'chat' && m.tier === 'free' && m.schema_endpoints?.includes('openai') && m.stream === true && freePrice(m.pricing) && m.id !== 'default' && m.id !== 'fast' && m.id !== 'pro')
      .map((m: any): Model => ({ id: `llm7:${m.id}`, provider: 'llm7', remoteId: m.id, name: m.name || m.id, maxInputTokens: Math.max(1, Number(m.context_window?.tokens) || 8192), maxOutputTokens: Math.max(1, Number(m.max_output_tokens) || 4096), tools: m.tools_calling === true, detail: 'LLM7.io · verified zero price' }));
  }
  stream: ProviderAdapter['stream'] = (model, messages, tools, choice, key, signal, emit, maxOutputTokens) => streamChat('https://api.llm7.io/v1/chat/completions', model, messages, tools, choice, key, signal, emit, maxOutputTokens);
}
