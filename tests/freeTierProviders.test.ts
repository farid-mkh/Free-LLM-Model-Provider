import { it, expect, vi, afterEach } from 'vitest';
import { ZaiAdapter } from '../src/providers/zai';
import { GoogleGeminiAdapter } from '../src/providers/googleGemini';
import { GroqAdapter } from '../src/providers/groq';
import { KiloAdapter } from '../src/providers/kilo';
import { OllamaAdapter } from '../src/providers/ollama';
import { OpenRouterAdapter } from '../src/providers/openRouter';
import type { Model } from '../src/types';

afterEach(() => vi.unstubAllGlobals());
const signal = () => new AbortController().signal;
const sse = (...events: object[]) => new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n');
const list = (...ids: string[]) => new Response(JSON.stringify({ data: ids.map(id => ({ id })) }));

it('exposes only the free Z.AI Flash models', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => list('glm-4.7-flash', 'glm-4.5-flash', 'glm-5.4')));
  expect((await new ZaiAdapter().discover('key', signal())).map(m => m.remoteId)).toEqual(['glm-4.7-flash', 'glm-4.5-flash']);
  vi.stubGlobal('fetch', vi.fn(async () => list('glm-4.7-flash', 'glm-5.4')));
  expect((await new ZaiAdapter().discover('key', signal())).map(m => m.remoteId)).toEqual(['glm-4.7-flash']);
  vi.stubGlobal('fetch', vi.fn(async () => list('glm-5.4')));
  expect(await new ZaiAdapter().discover('key', signal())).toEqual([]);
});

it('sends nothing to Gemini until the free tier is confirmed', async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  expect(await new GoogleGeminiAdapter().discover('key', signal())).toEqual([]);
  expect(fetchMock).not.toHaveBeenCalled();
});

it('lists only free-tier Gemini models and reports a bad key', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => list('models/gemini-3.8-flash', 'models/gemini-4-neon')));
  const adapter = new GoogleGeminiAdapter(() => true);
  expect((await adapter.discover('key', signal())).map(m => m.remoteId)).toEqual(['gemini-3.8-flash']);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 400 })));
  await expect(adapter.discover('bad', signal())).rejects.toMatchObject({ kind: 'auth' });
});

it('returns thought signatures with tool history, using a placeholder for unknown calls', async () => {
  const signature = { google: { thought_signature: 'abc' } };
  const bodies: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return sse({ choices: [{ delta: { tool_calls: [{ id: 'c1', function: { name: 'run', arguments: '{}' }, extra_content: signature }] } }] });
  }));
  const adapter = new GoogleGeminiAdapter(() => true);
  const model = { remoteId: 'gemini-3.8-flash' } as Model;
  const history = (id: string) => [{ role: 'assistant' as const, content: null, tool_calls: [{ id, type: 'function' as const, function: { name: 'run', arguments: '{}' } }] }];
  await adapter.stream(model, [], [], undefined, 'key', signal(), () => {});
  await adapter.stream(model, history('c1'), [], undefined, 'key', signal(), () => {});
  await adapter.stream(model, history('other'), [], undefined, 'key', signal(), () => {});
  expect(bodies[1].messages[0].tool_calls[0].extra_content).toEqual(signature);
  expect(bodies[2].messages[0].tool_calls[0].extra_content).toEqual({ google: { thought_signature: 'skip_thought_signature_validator' } });
});

it('does not contact Kilo while it is off', async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  for (const adapter of [new KiloAdapter()]) {
    expect(await adapter.discover('key', signal())).toEqual([]);
    expect(() => adapter.stream({} as Model, [], [], undefined, 'key', signal(), () => {})).toThrow('turned off');
  }
  expect(fetchMock).not.toHaveBeenCalled();
});

it('lists only free Kilo models and never sends a key', async () => {
  const free = { prompt: '0', completion: '0' }, text = { output_modalities: ['text'] };
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ data: [
    { id: 'a:free', pricing: free, architecture: text, context_length: 1000 },
    { id: 'paid', pricing: { prompt: '1', completion: '1' }, architecture: text },
    { id: 'zero-but-not-marked', pricing: free, architecture: text }
  ] })));
  vi.stubGlobal('fetch', fetchMock);
  expect((await new KiloAdapter(() => true).discover('key', signal())).map(m => m.remoteId)).toEqual(['a:free']);
  expect(fetchMock.mock.calls[0]?.[1].headers).toEqual({});
});

it('asks OpenRouter to deny data collection only in no-training mode', async () => {
  const bodies: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return sse({ choices: [{ delta: { content: 'ok' } }] }); }));
  for (const on of [false, true]) await new OpenRouterAdapter(() => on).stream({ remoteId: 'a:free' } as Model, [], [], undefined, 'key', signal(), () => {});
  expect(bodies.map(body => body.provider)).toEqual([undefined, { data_collection: 'deny' }]);
});

it('leaves out Ollama models that run in the cloud', async () => {
  const entry = (name: string, extra = {}) => ({ name, size: 100, digest: 'd', ...extra });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/tags')) return new Response(JSON.stringify({ models: [entry('gpt-oss:120b-cloud'), entry('tagged', { remote_host: 'h' }), entry('copy'), entry('local')] }));
    return new Response(JSON.stringify({ capabilities: ['completion'], ...(JSON.parse(String(init?.body)).model === 'copy' ? { remote_model: 'm' } : {}) }));
  }));
  expect((await new OllamaAdapter().discover(undefined, signal())).map(m => m.remoteId)).toEqual(['local']);
});

it('turns reasoning off for short requests and retries if the model requires it', async () => {
  const bodies: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)); bodies.push(body);
    return body.reasoning ? new Response('', { status: 400 }) : sse({ choices: [{ delta: { content: 'ok' } }] });
  }));
  const kilo = new KiloAdapter(() => true);
  await kilo.stream({ remoteId: 'a:free' } as Model, [], [], undefined, undefined, signal(), () => {}, 512);
  await kilo.stream({ remoteId: 'a:free' } as Model, [], [], undefined, undefined, signal(), () => {});
  expect(bodies.map(body => [body.reasoning, body.max_tokens])).toEqual([[{ enabled: false }, 1024], [undefined, 1024], [undefined, undefined]]);
});

it('sends nothing to Groq until the Free plan is confirmed', async () => {
  const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
  const adapter = new GroqAdapter();
  expect(await adapter.discover('key', signal())).toEqual([]);
  expect(() => adapter.stream({ remoteId: 'openai/gpt-oss-20b' } as Model, [], [], undefined, 'key', signal(), () => {})).toThrow('Confirm');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('lists only active free-plan Groq models with small limits', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [{ id: 'openai/gpt-oss-120b', active: true }, { id: 'openai/gpt-oss-20b', active: false }, { id: 'llama-3.3-70b-versatile' }] }))));
  const found = await new GroqAdapter(() => true).discover('key', signal());
  expect(found.map(m => [m.remoteId, m.maxInputTokens, m.maxOutputTokens])).toEqual([['openai/gpt-oss-120b', 5000, 2000]]);
  expect('noTraining' in new GroqAdapter()).toBe(false);
});

it.each([
  ['openai/gpt-oss-20b', undefined, { max_tokens: 2000, include_reasoning: false, reasoning_effort: 'low' }],
  ['openai/gpt-oss-20b', 128, { max_tokens: 1024, include_reasoning: false, reasoning_effort: 'low' }],
  ['qwen/qwen3.8-27b', undefined, { max_tokens: 2000, reasoning_format: 'hidden' }],
  ['qwen/qwen3.8-27b', 512, { max_tokens: 1024, reasoning_format: 'hidden', reasoning_effort: 'none' }]
])('limits Groq output and hides reasoning for %s (%s)', async (remoteId, limit, expected) => {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('data: [DONE]\n\n'));
  vi.stubGlobal('fetch', fetchMock);
  await new GroqAdapter(() => true).stream({ remoteId } as Model, [], [], undefined, 'key', signal(), () => {}, limit);
  const { model, messages, stream, ...rest } = JSON.parse(String(fetchMock.mock.calls[0]![1]!.body));
  expect(rest).toEqual(expected);
});
