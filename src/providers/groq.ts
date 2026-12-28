import type { ProviderAdapter } from './baseProvider';
import { ProviderError, type Model } from '../types';
import { fetchJson, streamChat } from './openAICompatible';

const base = 'https://api.groq.com/openai/v1';
// Chat models with limits in Groq's free-plan table. Groq's other chat models are enterprise-only or shut down.
const freeModels = [
  { id: 'openai/gpt-oss-120b', name: 'GPT-OSS 120B' },
  { id: 'openai/gpt-oss-20b', name: 'GPT-OSS 20B' },
  { id: 'qwen/qwen3.8-27b', name: 'Qwen 3.8 27B' }
];
// The free plan allows about 8,000 tokens per minute, far less than these models' context windows.
const maxInput = 5_000, maxOutput = 2_000;

export class GroqAdapter implements ProviderAdapter {
  readonly id = 'groq'; readonly label = 'Groq'; readonly requiresKey = true;
  readonly status = 'Saving a key asks you to confirm the Free plan; the API cannot verify it. A paid account can be charged. Small requests only.';
  constructor(private readonly confirmed: () => boolean = () => false) {}

  async discover(key: string | undefined, signal: AbortSignal): Promise<Model[]> {
    if (!key || !this.confirmed()) return [];
    const result = await fetchJson(`${base}/models`, key, signal);
    if (!Array.isArray(result?.data)) throw new ProviderError('protocol', 'Groq returned an invalid model list.');
    const available = new Set(result.data.filter((m: any) => m?.active !== false).map((m: any) => m?.id));
    return freeModels.filter(m => available.has(m.id))
      .map((m): Model => ({ id: `groq:${m.id}`, provider: 'groq', remoteId: m.id, name: m.name, maxInputTokens: maxInput, maxOutputTokens: maxOutput, tools: true, detail: 'Groq free plan (confirmed by you) · small requests' }));
  }

  stream: ProviderAdapter['stream'] = (model, messages, tools, choice, key, signal, emit, maxOutputTokens) => {
    if (!this.confirmed()) throw new ProviderError('auth', 'Confirm the Groq Free plan in Free LLM Providers first.');
    const short = maxOutputTokens !== undefined && maxOutputTokens < 1024;
    // Keep reasoning out of the answer, and keep it small when the answer must be quick.
    const reasoning = model.remoteId.startsWith('qwen/')
      ? { reasoning_format: 'hidden', ...(short ? { reasoning_effort: 'none' } : {}) }
      // Hidden reasoning counts against the output limit, so gpt-oss always reasons briefly.
      : { include_reasoning: false, reasoning_effort: 'low' };
    // Always send a limit, so one answer cannot use up the minute's allowance.
    return streamChat(`${base}/chat/completions`, model, messages, tools, choice, key, signal, emit, short ? 1024 : Math.min(maxOutputTokens ?? maxOutput, maxOutput), reasoning);
  };
}
