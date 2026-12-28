import type { Model } from '../types';

// Coarse tiers from published coding and terminal benchmarks, checked December 2026. 1 is strongest.
// Mostly Vals AI Terminal-Bench 2.1; vendor figures where no independent score was found. Not measured by this extension.
const tiers: Record<number, readonly string[]> = {
  1: ['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.6-flash', 'glm-5.3'],
  2: ['glm-5.3-flash', 'intellect-4', 'flint-v1.1', 'qwen3.8-27b', 'gemini-3-flash-preview', 'nemotron-3-ultra-550b-a55b', 'gemini-3.5-flash-lite', 'nemotron-3.5-super-vl'],
  3: ['gemini-3.1-flash-lite', 'gemma-4-31b-it', 'gemma-4-26b-a4b-it', 'gpt-oss-120b', 'gpt-oss-20b', 'glm-4.7-flash', 'nemotron-3.5-lightning', 'nemotron-3-nano-omni-30b-a3b-reasoning']
};
const unscored = 4;

export function benchmarkTier(remoteId: string): number {
  // The same model has different prefixes and suffixes at different providers.
  const name = remoteId.toLowerCase().replace(/^.*\//, '').replace(/[:-]free$/, '');
  const found = Object.entries(tiers).find(([, names]) => names.includes(name));
  return found ? Number(found[0]) : unscored;
}

function group(model: Model): number {
  // Local models stay first, so sorting never starts sending code off this machine ahead of them.
  if (model.provider === 'ollama') return 0;
  // Kilo's free models may train on prompts, and Groq's free plan accepts only small requests.
  return model.provider === 'kilo' ? 3 : model.provider === 'groq' ? 2 : 1;
}

/** Stable: models in the same group and tier keep their current order, as do local models. */
export function sortByBenchmarks(models: readonly Model[]): Model[] {
  const tier = (model: Model) => model.provider === 'ollama' ? 0 : benchmarkTier(model.remoteId);
  return [...models].sort((a, b) => group(a) - group(b) || tier(a) - tier(b));
}
