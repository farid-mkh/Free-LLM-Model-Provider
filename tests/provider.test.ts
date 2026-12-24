import { describe, it, expect, vi, afterEach } from 'vitest';
import { ModelCatalog } from '../src/catalog/modelCatalog';
import { ProviderRegistry } from '../src/providers/providerRegistry';
import { OpenRouterAdapter } from '../src/providers/openRouter';
import { Llm7Adapter } from '../src/providers/llm7';
import { freePrice, ChatSseParser, streamChat } from '../src/providers/openAICompatible';
import type { Model } from '../src/types';
const model: Model = { id: 'openrouter:test:free', provider: 'openrouter', remoteId: 'test:free', name: 'Test', maxInputTokens: 1000, maxOutputTokens: 100, tools: true, detail: 'free' };
afterEach(() => vi.unstubAllGlobals());
describe('catalog and registry', () => {
  it('parses the installed catalog and exposes all lookup functions', () => {
    const catalog = new ModelCatalog();
    expect(catalog.all().length).toBeGreaterThan(0);
    expect(catalog.search('cerebras').length).toBeGreaterThan(0);
    expect(catalog.get('gpt-oss-120b')?.provider).toBe('cerebras');
    expect(catalog.providers().length).toBeGreaterThan(0);
    expect(catalog.byProvider('cerebras').length).toBeGreaterThan(0);
  });
  it('registers six distinct adapters', () => {
    const registry = new ProviderRegistry();
    expect(registry.adapters.map(a => a.id)).toEqual(['openrouter', 'llm7', 'opencode', 'gemini', 'groq', 'cerebras']);
    expect(registry.get('openrouter')).toBe(registry.adapters[0]);
  });
});
describe('free policy', () => {
  it('rejects unknown and nonzero prices', () => {
    expect(freePrice(undefined)).toBe(false);
    expect(freePrice({ prompt: '0' })).toBe(false);
    expect(freePrice({ prompt: '0', completion: '0.01' })).toBe(false);
    expect(freePrice({ prompt: '0', completion: '0', request: '1' })).toBe(false);
    expect(freePrice({ prompt: '0', completion: '0' })).toBe(true);
    expect(freePrice({ input: 0, output: 0, cached_input: 0 })).toBe(true);
    expect(freePrice({ input: 0, output: 1 })).toBe(false);
  });
  it('exposes only explicit zero-priced free variants and never falls back to paid', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [
      { id: 'vendor/free:free', pricing: { prompt: '0', completion: '0' }, architecture: { output_modalities: ['text'] }, supported_parameters: ['tools'] },
      { id: 'vendor/paid', pricing: { prompt: '1', completion: '1' }, architecture: { output_modalities: ['text'] } },
      { id: 'vendor/unknown:free', architecture: { output_modalities: ['text'] } }
    ] }), { status: 200 })));
    const models = await new OpenRouterAdapter().discover('secret', new AbortController().signal);
    expect(models.map(m => m.remoteId)).toEqual(['vendor/free:free']);
    expect(models[0]?.tools).toBe(true);
  });
});
describe('streaming and errors', () => {
  it('parses split SSE and fragmented tool arguments', () => {
    const parts: any[] = [], parser = new ChatSseParser(p => parts.push(p));
    parser.push('data: {"choices":[{"delta":{"content":"He');
    parser.push('llo"}}]}\n\ndata: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call1","function":{"name":"run","arguments":"{\\"x\\":"}}]}}]}\n\n');
    parser.push('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"1}"}}]}}]}\n\ndata: [DONE]\n\n');
    parser.finish();
    expect(parts).toEqual([{ text: 'Hello' }, { call: { id: 'call1', name: 'run', input: { x: 1 } } }]);
  });
  it.each([[401, 'auth'], [429, 'rate_limit'], [503, 'provider']])('classifies HTTP %i', async (status, kind) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status })));
    await expect(streamChat('https://example.test', model, [], [], undefined, 'key', new AbortController().signal, () => {})).rejects.toMatchObject({ kind });
  });
  it('cancels the request with AbortController', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => { if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError'); return new Response(''); }));
    const controller = new AbortController(); controller.abort();
    await expect(streamChat('https://example.test', model, [], [], undefined, 'key', controller.signal, () => {})).rejects.toMatchObject({ kind: 'cancelled' });
  });
});
it('handles CRLF boundaries split across chunks', () => {
  const parts: any[] = [], parser = new ChatSseParser(p => parts.push(p));
  parser.push('data: {"choices":[{"delta":{"content":"ok"}}]}\r');
  parser.push('\n\r\ndata: [DONE]\r\n\r\n'); parser.finish();
  expect(parts).toEqual([{ text: 'ok' }]);
});
it('accepts a live LLM7 free chat model only with zero input and output prices', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [
    { id: 'llama-4-maverick', name: 'llama-4-maverick', model_type: 'chat', tier: 'free', schema_endpoints: ['openai'], stream: true, pricing: { input: 0, output: 0 }, tools_calling: true },
    { id: 'seed-2-0-mini', name: 'seed-2.0-mini', model_type: 'chat', tier: 'pro', schema_endpoints: ['openai'], stream: true, pricing: { input: 0, output: 0 } }
  ] }), { status: 200 })));
  expect((await new Llm7Adapter().discover(undefined, new AbortController().signal)).map(m => m.remoteId)).toEqual(['llama-4-maverick']);
});
