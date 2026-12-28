import type { ProviderAdapter } from './baseProvider';
import type { Model } from '../types';
import { fetchJson, freePrice, streamShort } from './openAICompatible';
import { ProviderError } from '../types';
export class OpenRouterAdapter implements ProviderAdapter {
  readonly id = 'openrouter'; readonly label = 'OpenRouter'; readonly requiresKey = true; readonly noTraining = true;
  constructor(private readonly denyDataCollection: () => boolean = () => false) {}
  readonly status = 'Free variants require an API key; free requests have account rate limits.';
  async validateCredential(key: string, signal: AbortSignal): Promise<void> {
    const result = await fetchJson('https://openrouter.ai/api/v1/key', key, signal);
    if (!result?.data || typeof result.data !== 'object') throw new ProviderError('protocol', 'OpenRouter did not confirm the API key.');
    if (result.data.is_management_key === true) throw new ProviderError('auth', 'Use a standard OpenRouter inference key.');
  }
  async discover(key: string | undefined, signal: AbortSignal): Promise<Model[]> {
    if (!key) return [];
    const result = await fetchJson('https://openrouter.ai/api/v1/models', key, signal);
    if (!Array.isArray(result.data)) throw new Error('Invalid OpenRouter model list');
    return result.data.filter((m: any) => typeof m.id === 'string' && m.id.endsWith(':free') && freePrice(m.pricing) && m.architecture?.output_modalities?.includes('text'))
      .map((m: any): Model => ({ id: `openrouter:${m.id}`, provider: 'openrouter', remoteId: m.id, name: m.name || m.id, maxInputTokens: Math.max(1, Number(m.context_length) || 8192), maxOutputTokens: Math.max(1, Number(m.top_provider?.max_completion_tokens) || 4096), tools: Array.isArray(m.supported_parameters) && m.supported_parameters.includes('tools'), detail: 'OpenRouter free variant · rate limited' }));
  }
  stream: ProviderAdapter['stream'] = (model, messages, tools, choice, key, signal, emit, maxOutputTokens) => streamShort(this.denyDataCollection() ? { provider: { data_collection: 'deny' } } : undefined, 'https://openrouter.ai/api/v1/chat/completions', model, messages, tools, choice, key, signal, emit, maxOutputTokens);
}
