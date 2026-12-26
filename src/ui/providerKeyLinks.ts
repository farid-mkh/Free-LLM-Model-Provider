import type { ProviderId } from '../types';

export const providerKeyLinks: Record<ProviderId, { url: string; guidance: string }> = {
  ollama: { url: 'https://ollama.com/download', guidance: 'Install and start Ollama, then pull a local chat model. No API key is needed.' },
  openrouter: { url: 'https://openrouter.ai/settings/keys', guidance: 'Create a key, then use zero-price :free models within your account limits.' },
  llm7: { url: 'https://dash.llm7.io/', guidance: 'A key is optional for eligible anonymous access. The dashboard can issue a key.' },
  opencode: { url: 'https://opencode.ai/console', guidance: 'Open your account menu, then Personal API keys. Free chat models are restricted to OpenCode clients.' },
  gemini: { url: 'https://aistudio.google.com/apikey', guidance: 'Create a key in a Google AI Studio project without billing. Saving asks you to confirm the free tier; Google may use free-tier prompts for training.' },
  zai: { url: 'https://z.ai/manage-apikey/apikey-list', guidance: 'Create a Z.AI API key. Only the free Flash models are used.' },
  groq: { url: 'https://console.groq.com/keys', guidance: 'Create a key in GroqCloud. Free tier limits depend on your account.' },
  cerebras: { url: 'https://cloud.cerebras.ai/', guidance: 'Open API Keys in the Cerebras Cloud Console. Check your account quota.' },
  kilo: { url: 'https://kilo.ai/docs/gateway/usage-and-billing', guidance: 'No key needed. Turn it on in its card. Free models may train on your prompts.' }
};
