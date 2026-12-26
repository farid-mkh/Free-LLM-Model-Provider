import type { ProviderAdapter } from './baseProvider';
import type { Model } from '../types';
import { ProviderError } from '../types';
import { fetchJson, freePrice, streamChat } from './openAICompatible';

const base = 'https://ai-gateway.kilo.ai/api/v1';

// Used without a key, so requests cannot be billed.
export class KiloAdapter implements ProviderAdapter {
  readonly id = 'kilo'; readonly label = 'Kilo Gateway'; readonly requiresKey = false; readonly optIn = true;
  readonly status = 'Free models without a key, limited per IP address. Kilo marks them as possibly training on your prompts.';
  constructor(readonly enabled: () => boolean = () => false) {}

  async discover(_key: string | undefined, signal: AbortSignal): Promise<Model[]> {
    if (!this.enabled()) return [];
    const result = await fetchJson(`${base}/models`, undefined, signal);
    if (!Array.isArray(result?.data)) throw new ProviderError('protocol', 'Kilo returned an invalid model list.');
    return result.data.filter((m: any) => typeof m?.id === 'string' && (m.isFree === true || m.id.endsWith(':free')) && freePrice(m.pricing) && m.architecture?.output_modalities?.includes('text'))
      .map((m: any): Model => {
        const context = Number(m.context_length) || 8192;
        const output = Math.max(1, Math.min(Number(m.top_provider?.max_completion_tokens) || 4096, Math.floor(context / 4)));
        return { id: `kilo:${m.id}`, provider: 'kilo', remoteId: m.id, name: m.name || m.id, maxInputTokens: context - output, maxOutputTokens: output, tools: Array.isArray(m.supported_parameters) && m.supported_parameters.includes('tools'), detail: 'Kilo free model · may train on prompts' };
      });
  }

  stream: ProviderAdapter['stream'] = (model, messages, tools, choice, _key, signal, emit, maxOutputTokens) => {
    if (!this.enabled()) throw new ProviderError('provider', 'Kilo Gateway is turned off.');
    // Reasoning can use up a small output budget before any answer text appears.
    const limit = maxOutputTokens === undefined ? undefined : Math.max(maxOutputTokens, 1024);
    return streamChat(`${base}/chat/completions`, model, messages, tools, choice, undefined, signal, emit, limit);
  };
}
