import type { ProviderAdapter } from './baseProvider';
import type { Model } from '../types';
import { ProviderError } from '../types';
import { httpError, streamChat } from './openAICompatible';

const origin = 'http://127.0.0.1:11434';

async function localJson(path: string, signal: AbortSignal, body?: object): Promise<any> {
  let response: Response;
  try {
    response = await fetch(origin + path, { method: body ? 'POST' : 'GET', headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, signal });
  } catch (error) {
    if (signal.aborted) throw new ProviderError('cancelled', 'Ollama request cancelled or timed out.');
    throw new ProviderError('provider', 'Cannot reach local Ollama. Start Ollama and refresh models.');
  }
  if (!response.ok) throw httpError(response);
  try { return await response.json(); }
  catch { throw new ProviderError('protocol', 'Ollama returned invalid JSON.'); }
}

function contextWindow(show: any): number {
  const declared = Object.entries(show?.model_info ?? {}).find(([key]) => key.endsWith('.context_length'))?.[1];
  const match = typeof show?.parameters === 'string' ? show.parameters.match(/(?:^|\n)\s*num_ctx\s+(\d+)/) : null;
  const configured = match ? Number(match[1]) : 4096;
  const limit = Number(declared);
  return Math.max(512, Math.min(Number.isFinite(configured) && configured > 0 ? configured : 4096, Number.isFinite(limit) && limit > 0 ? limit : 4096));
}

export class OllamaAdapter implements ProviderAdapter {
  readonly id = 'ollama'; readonly label = 'Ollama (local)'; readonly requiresKey = false; readonly noTraining = true;
  readonly status = 'Runs installed local models on 127.0.0.1:11434. Cloud models are excluded; no API key is needed.';

  async discover(_key: string | undefined, signal: AbortSignal): Promise<Model[]> {
    const catalog = await localJson('/api/tags', signal);
    if (!Array.isArray(catalog?.models)) throw new ProviderError('protocol', 'Ollama returned an invalid model list.');
    const models: Model[] = [];
    for (const entry of catalog.models) {
      const name = entry?.name;
      if (typeof name !== 'string' || !name || /[:-]cloud$/i.test(name) || entry.remote_host || entry.remote_model || !(Number(entry.size) > 0) || typeof entry.digest !== 'string' || !entry.digest) continue;
      const show = await localJson('/api/show', signal, { model: name });
      // Cloud models, including renamed copies, name the remote server they run on.
      if (show?.remote_host || show?.remote_model) continue;
      if (!Array.isArray(show?.capabilities) || !show.capabilities.includes('completion')) continue;
      const context = contextWindow(show);
      const maxOutputTokens = Math.max(128, Math.min(4096, Math.floor(context / 4)));
      models.push({ id: `ollama:${name}`, provider: 'ollama', remoteId: name, name, maxInputTokens: context - maxOutputTokens, maxOutputTokens, tools: show.capabilities.includes('tools'), detail: 'Ollama · local model · no provider fee' });
    }
    return models;
  }

  stream: ProviderAdapter['stream'] = (model, messages, tools, choice, _key, signal, emit, maxOutputTokens) => streamChat(`${origin}/v1/chat/completions`, model, messages, tools, choice, undefined, signal, emit, maxOutputTokens, { stream_options: { include_usage: true } });
}
