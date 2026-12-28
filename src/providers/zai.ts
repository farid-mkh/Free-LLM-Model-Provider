import type { ProviderAdapter } from './baseProvider';
import { ProviderError, type Model } from '../types';
import { fetchJson, streamChat } from './openAICompatible';

const base = 'https://api.z.ai/api/paas/v4';
// Only IDs that Z.AI's pricing page lists as Free. Other GLM models, including newer Flash ones, are paid.
const freeModels = [
  { id: 'glm-4.7-flash', name: 'GLM-4.7-Flash', input: 128_000 },
  { id: 'glm-4.5-flash', name: 'GLM-4.5-Flash', input: 96_000 }
];

export class ZaiAdapter implements ProviderAdapter {
  readonly id = 'zai'; readonly label = 'Z.AI'; readonly requiresKey = true; readonly noTraining = true;
  readonly status = 'Only the Flash models Z.AI prices as free are shown; rate limits apply.';
  async discover(key: string | undefined, signal: AbortSignal): Promise<Model[]> {
    if (!key) return [];
    const result = await fetchJson(`${base}/models`, key, signal);
    if (!Array.isArray(result?.data)) throw new ProviderError('protocol', 'Z.AI returned an invalid model list.');
    const available = new Set(result.data.map((model: any) => model?.id));
    return freeModels.filter(model => available.has(model.id))
      .map((m): Model => ({ id: `zai:${m.id}`, provider: 'zai', remoteId: m.id, name: m.name, maxInputTokens: m.input, maxOutputTokens: 16_000, tools: true, detail: 'Z.AI free model · rate limited' }));
  }
  stream: ProviderAdapter['stream'] = (model, messages, tools, _choice, key, signal, emit, maxOutputTokens) => {
    // Thinking can consume a small output budget before any answer text appears.
    const short = maxOutputTokens !== undefined && maxOutputTokens < 1024;
    // Z.AI accepts only tool_choice "auto".
    return streamChat(`${base}/chat/completions`, model, messages, tools, 'auto', key, signal, emit, short ? 1024 : maxOutputTokens, short && model.remoteId === 'glm-4.7-flash' ? { thinking: { type: 'disabled' } } : undefined);
  };
}
