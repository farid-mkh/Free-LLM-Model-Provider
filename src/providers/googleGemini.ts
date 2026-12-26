import type { ProviderAdapter } from './baseProvider';
import type { ChatMessage, Model } from '../types';
import { ProviderError } from '../types';
import { fetchJson, streamChat } from './openAICompatible';

const base = 'https://generativelanguage.googleapis.com/v1beta/openai';
// Text models that Google's pricing page lists as free of charge on the Free tier.
const freeModels = [
  { id: 'gemini-helium', name: 'Gemini Helium' },
  { id: 'gemini-4-hydrogen', name: 'Gemini Hydrogen' },
  { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
  { id: 'gemini-3.6-flash', name: 'Gemini 3.6 Flash' },
  { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite' },
  { id: 'gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash-Lite' },
  { id: 'gemini-3-flash-preview', name: 'Gemini 3 Flash Preview' }
];
// Documented placeholder for tool calls whose original thought signature is not available.
const skipSignature = { google: { thought_signature: 'skip_thought_signature_validator' } };

export class GoogleGeminiAdapter implements ProviderAdapter {
  readonly id = 'gemini'; readonly label = 'Google Gemini'; readonly requiresKey = true;
  readonly status = 'Saving a key asks you to confirm the free tier; the API cannot verify it. A project with billing enabled can be charged. Google may use free-tier prompts for training.';
  private readonly signatures = new Map<string, unknown>();
  constructor(private readonly confirmed: () => boolean = () => false) {}

  async discover(key: string | undefined, signal: AbortSignal): Promise<Model[]> {
    if (!key || !this.confirmed()) return [];
    let result: any;
    try { result = await fetchJson(`${base}/models`, key, signal); }
    catch (error) {
      // Google answers an invalid key with HTTP 400.
      if (error instanceof ProviderError && error.message.includes('HTTP 400')) throw new ProviderError('auth', 'Provider rejected the API key.');
      throw error;
    }
    if (!Array.isArray(result?.data)) throw new ProviderError('protocol', 'Gemini returned an invalid model list.');
    const available = new Set(result.data.map((m: any) => String(m?.id).replace(/^models\//, '')));
    return freeModels.filter(m => available.has(m.id))
      .map((m): Model => ({ id: `gemini:${m.id}`, provider: 'gemini', remoteId: m.id, name: m.name, maxInputTokens: 1_000_000, maxOutputTokens: 65_536, tools: true, detail: 'Gemini free tier (confirmed by you)' }));
  }

  stream: ProviderAdapter['stream'] = (model, messages, tools, choice, key, signal, emit, maxOutputTokens) => {
    if (!this.confirmed()) throw new ProviderError('auth', 'Confirm the Gemini free tier in Free LLM Providers first.');
    // Thinking cannot be turned off, so give short requests room for it.
    const short = maxOutputTokens !== undefined && maxOutputTokens < 1024;
    return streamChat(`${base}/chat/completions`, model, this.withSignatures(messages), tools, choice, key, signal, part => {
      if (part.call?.extra) this.signatures.set(part.call.id, part.call.extra);
      emit(part);
    }, short ? 1024 : maxOutputTokens, short ? { reasoning_effort: 'low' } : undefined);
  };

  private withSignatures(messages: ChatMessage[]): ChatMessage[] {
    return messages.map(message => {
      if (!message.tool_calls?.length) return message;
      const known = message.tool_calls.some(call => this.signatures.has(call.id));
      return { ...message, tool_calls: message.tool_calls.map((call, index) => {
        const extra = this.signatures.get(call.id) ?? (!known && index === 0 ? skipSignature : undefined);
        return extra ? { ...call, extra_content: extra } : call;
      }) };
    });
  }
}
