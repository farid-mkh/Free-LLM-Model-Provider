import type { ProviderAdapter } from './baseProvider';
import { OpenRouterAdapter } from './openRouter';
import { Llm7Adapter } from './llm7';
import { OpenCodeAdapter } from './openCode';
import { GoogleGeminiAdapter } from './googleGemini';
import { GroqAdapter } from './groq';
import { CerebrasAdapter } from './cerebras';
import { OllamaAdapter } from './ollama';
import type { ProviderId } from '../types';
export class ProviderRegistry {
  readonly adapters: readonly ProviderAdapter[] = [new OllamaAdapter(), new OpenRouterAdapter(), new Llm7Adapter(), new OpenCodeAdapter(), new GoogleGeminiAdapter(), new GroqAdapter(), new CerebrasAdapter()];
  get(id: ProviderId): ProviderAdapter { const adapter = this.adapters.find(p => p.id === id); if (!adapter) throw new Error(`Unknown provider: ${id}`); return adapter; }
}
