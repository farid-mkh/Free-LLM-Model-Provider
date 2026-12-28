import type { ProviderAdapter } from './baseProvider';
import { OpenRouterAdapter } from './openRouter';
import { Llm7Adapter } from './llm7';
import { OpenCodeAdapter } from './openCode';
import { GoogleGeminiAdapter } from './googleGemini';
import { GroqAdapter } from './groq';
import { CerebrasAdapter } from './cerebras';
import { OllamaAdapter } from './ollama';
import { ZaiAdapter } from './zai';
import { KiloAdapter } from './kilo';
import type { ProviderId } from '../types';
export class ProviderRegistry {
  readonly adapters: readonly ProviderAdapter[];
  constructor(geminiConfirmed: () => boolean = () => false, enabled: (id: ProviderId) => boolean = () => false, noTraining: () => boolean = () => false) {
    this.adapters = [new OllamaAdapter(), new OpenRouterAdapter(noTraining), new ZaiAdapter(), new GoogleGeminiAdapter(geminiConfirmed), new Llm7Adapter(), new OpenCodeAdapter(), new GroqAdapter(), new CerebrasAdapter(), new KiloAdapter(() => enabled('kilo'))];
  }
  get(id: ProviderId): ProviderAdapter { const adapter = this.adapters.find(p => p.id === id); if (!adapter) throw new Error(`Unknown provider: ${id}`); return adapter; }
}
