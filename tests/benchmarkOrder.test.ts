import { it, expect } from 'vitest';
import { benchmarkTier, sortByBenchmarks } from '../src/services/benchmarkOrder';
import type { Model, ProviderId } from '../src/types';

const model = (provider: ProviderId, remoteId: string) => ({ id: `${provider}:${remoteId}`, provider, remoteId }) as Model;

it('recognises a model under each provider\'s name for it', () => {
  expect(['nvidia/nemotron-3.5-lightning:free', 'openai/gpt-oss-120b', 'z-ai/glm-5.3:free', 'Qwen3.8-27B', 'glm-5.3-flash', '~z-ai/glm-latest:free', 'openrouter/free'].map(benchmarkTier)).toEqual([3, 3, 1, 2, 2, 4, 4]);
});

it('keeps local models first, then sorts, with Groq and Kilo last', () => {
  const models = [model('kilo', 'z-ai/glm-5.3:free'), model('groq', 'openai/gpt-oss-120b'), model('openrouter', 'unknown/a:free'), model('openrouter', 'nvidia/nemotron-3.5-lightning:free'), model('ollama', 'tiny'), model('gemini', 'gemini-3.8-flash'), model('ollama', 'glm-5.3'), model('openrouter', 'unknown/b:free'), model('groq', 'qwen/qwen3.8-27b')];
  expect(sortByBenchmarks(models).map(m => m.id)).toEqual(['ollama:tiny', 'ollama:glm-5.3', 'gemini:gemini-3.8-flash', 'openrouter:nvidia/nemotron-3.5-lightning:free', 'openrouter:unknown/a:free', 'openrouter:unknown/b:free', 'groq:qwen/qwen3.8-27b', 'groq:openai/gpt-oss-120b', 'kilo:z-ai/glm-5.3:free']);
});
