import type { Model } from '../types';
import type { ProviderAdapter } from '../providers/baseProvider';
export async function testModel(adapter: ProviderAdapter, model: Model, key: string | undefined, signal: AbortSignal): Promise<string> {
  let output = '';
  await adapter.stream(model, [{ role: 'user', content: 'Reply with OK.' }], [], undefined, key, signal, part => { output += part.text ?? ''; });
  return output;
}
