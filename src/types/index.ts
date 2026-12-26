export type ProviderId = 'llm7' | 'opencode' | 'openrouter' | 'gemini' | 'groq' | 'cerebras' | 'ollama' | 'zai' | 'kilo';
export interface CatalogEntry { id: string; name: string; provider: string; supportsTools?: boolean }
export interface Model { id: string; provider: ProviderId; remoteId: string; name: string; maxInputTokens: number; maxOutputTokens: number; tools: boolean; detail: string }
export type ChatMessage = { role: 'system' | 'user' | 'assistant' | 'tool'; content: string | null; tool_call_id?: string; tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[] };
export class ProviderError extends Error { constructor(public readonly kind: 'auth' | 'rate_limit' | 'timeout' | 'cancelled' | 'provider' | 'protocol', message: string, public readonly retryAfter?: string) { super(message); this.name = 'ProviderError'; } }
