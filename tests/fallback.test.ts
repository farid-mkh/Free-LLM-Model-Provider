import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => ({
  EventEmitter: class { event = () => ({ dispose() {} }); fire() {} dispose() {} },
  LanguageModelChatToolMode: { Auto: 1, Required: 2 },
  CancellationTokenSource: class { token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) }; },
  LanguageModelTextPart: class { constructor(public value: string) {} },
  LanguageModelToolCallPart: class { constructor(public callId: string, public name: string, public input: object) {} },
  window: { showInformationMessage: vi.fn() }
}));
import * as vscode from 'vscode';
import { FreeLanguageModelProvider, orderFallbackModels } from '../src/copilot/languageModelProvider';
import { ProviderError, type Model } from '../src/types';
const first: Model = { id: 'openrouter:first:free', provider: 'openrouter', remoteId: 'first:free', name: 'First', maxInputTokens: 1000, maxOutputTokens: 100, tools: true, detail: '' };
const second: Model = { ...first, id: 'llm7:second', provider: 'llm7', remoteId: 'second', name: 'Second' };
function setup(enabled: boolean, firstStream: (emit: (part: { text?: string }) => void) => Promise<void>, secondAvailable = true) {
  const secondStream = vi.fn(async (_m, _msgs, _tools, _choice, _key, _signal, emit) => emit({ text: 'fallback' }));
  const adapters = {
    openrouter: { id: 'openrouter', requiresKey: true, discover: vi.fn(async () => [first]), stream: vi.fn(async (_m, _msgs, _tools, _choice, _key, _signal, emit) => firstStream(emit)) },
    llm7: { id: 'llm7', requiresKey: false, discover: vi.fn(async () => secondAvailable ? [second] : []), stream: secondStream }
  } as any;
  const registry = { get: (id: string) => adapters[id] } as any;
  const credentials = { get: vi.fn(async (id: string) => id === 'openrouter' ? 'key' : undefined) } as any;
  const provider = new FreeLanguageModelProvider(registry, credentials, () => 1000, () => enabled);
  (provider as any).models = new Map([[first.id, first], [second.id, second]]);
  const report = vi.fn();
  const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) } as any;
  const run = (autocomplete = false) => provider.provideLanguageModelChatResponse({ id: first.id } as any, [], { toolMode: 1, modelOptions: { freeLlmAutocomplete: autocomplete } }, { report }, token);
  return { run, report, secondStream, adapters, provider };
}
describe('automatic free fallback', () => {
  it('switches on 429 before any output when enabled', async () => {
    const s = setup(true, async () => { throw new ProviderError('rate_limit', 'quota'); });
    await s.run();
    expect(s.secondStream).toHaveBeenCalledOnce();
    expect(s.report.mock.calls.map(c => c[0].value)).toEqual(['fallback']);
  });
  it('always switches for autocomplete even when Chat fallback is disabled', async () => {
    const s = setup(false, async () => { throw new ProviderError('rate_limit', 'quota'); });
    await s.run(true);
    expect(s.secondStream).toHaveBeenCalledOnce();
  });
  it('does not switch when disabled', async () => {
    const s = setup(false, async () => { throw new ProviderError('rate_limit', 'quota'); });
    await expect(s.run()).rejects.toMatchObject({ kind: 'rate_limit' });
    expect(s.secondStream).not.toHaveBeenCalled();
  });
  it('does not switch after autocomplete text has streamed', async () => {
    const s = setup(true, async emit => { emit({ text: 'partial' }); throw new ProviderError('rate_limit', 'quota'); });
    await expect(s.run(true)).rejects.toMatchObject({ kind: 'rate_limit' });
    expect(s.secondStream).not.toHaveBeenCalled();
  });
  it('does not use a model that fails live free verification', async () => {
    const s = setup(true, async () => { throw new ProviderError('rate_limit', 'quota'); }, false);
    await expect(s.run()).rejects.toMatchObject({ kind: 'rate_limit' });
    expect(s.secondStream).not.toHaveBeenCalled();
  });
});

it('orders free fallback candidates by user priority', () => {
  const third: Model = { ...first, id: 'openrouter:third:free', remoteId: 'third:free', name: 'Third' };
  expect(orderFallbackModels([first, second, third], [third.id, first.id]).map(model => model.id)).toEqual([third.id, first.id, second.id]);
});

it('can hide Copilot models without removing autocomplete model metadata', () => {
  const registry = { get: () => ({ label: 'OpenRouter' }) } as any;
  const provider = new FreeLanguageModelProvider(registry, {} as any, () => 1000, () => true, () => [], () => false);
  (provider as any).models = new Map([[first.id, first]]);
  expect(provider.provideLanguageModelChatInformation()).toEqual([]);
  expect(provider.getModelInformation(first.id)?.id).toBe(first.id);
});

it('keeps fallback local when an Ollama model is selected', async () => {
  const local: Model = { ...first, id: 'ollama:local', provider: 'ollama', remoteId: 'local', name: 'Local' };
  const remoteStream = vi.fn();
  const localAdapter = { id: 'ollama', label: 'Ollama', requiresKey: false, discover: vi.fn(async () => [local]), stream: vi.fn(async () => { throw new ProviderError('rate_limit', 'busy'); }) };
  const remoteAdapter = { id: 'openrouter', label: 'OpenRouter', requiresKey: true, discover: vi.fn(async () => [first]), stream: remoteStream };
  const provider = new FreeLanguageModelProvider({ get: (id: string) => id === 'ollama' ? localAdapter : remoteAdapter } as any, { get: async () => 'key' } as any, () => 1000);
  (provider as any).models = new Map([[local.id, local], [first.id, first]]);
  const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) } as any;
  await expect(provider.provideLanguageModelChatResponse({ id: local.id } as any, [], { toolMode: 1 }, { report: vi.fn() }, token)).rejects.toMatchObject({ kind: 'rate_limit' });
  expect(remoteStream).not.toHaveBeenCalled();
});

const failing = (kind: ProviderError['kind'], retryAfter?: string) => async () => { throw new ProviderError(kind, 'failed', retryAfter); };

describe('fallback after other failures', () => {
  it.each(['provider', 'protocol', 'timeout'] as const)('switches on a %s error before output', async kind => {
    const s = setup(true, failing(kind));
    await s.run();
    expect(s.secondStream).toHaveBeenCalledOnce();
  });
  it('switches when the selected model has been removed', async () => {
    const s = setup(true, async () => {});
    s.adapters.openrouter.discover.mockResolvedValue([]);
    await s.run();
    expect(s.secondStream).toHaveBeenCalledOnce();
  });
  it('reports a rejected key for the selected model instead of switching', async () => {
    const s = setup(true, failing('auth'));
    await expect(s.run()).rejects.toMatchObject({ kind: 'auth' });
    expect(s.secondStream).not.toHaveBeenCalled();
  });
  it('skips a rate-limited model until its cooldown ends', async () => {
    vi.useFakeTimers();
    try {
      const s = setup(true, failing('rate_limit', '120'));
      await s.run();
      await s.run();
      expect(s.adapters.openrouter.stream).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(121_000);
      await s.run();
      expect(s.adapters.openrouter.stream).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });
  it('reuses the model list for five minutes', async () => {
    vi.useFakeTimers();
    try {
      const s = setup(true, async () => {});
      await s.run();
      await s.run();
      expect(s.adapters.openrouter.discover).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(5 * 60_000 + 1);
      await s.run();
      expect(s.adapters.openrouter.discover).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });
});

describe('cooldown reporting', () => {
  const notice = vi.mocked(vscode.window.showInformationMessage);
  it('announces the replacement once per request, including when the selected model is cooling', async () => {
    const s = setup(true, failing('rate_limit', '120'));
    notice.mockClear();
    await s.run();
    await s.run();
    expect(notice).toHaveBeenCalledTimes(2);
  });
  it('stays quiet for autocomplete', async () => {
    const s = setup(true, failing('rate_limit'));
    notice.mockClear();
    await s.run(true);
    expect(notice).not.toHaveBeenCalled();
  });
  it('reports the remaining cooldown when the fallback fails too', async () => {
    const s = setup(true, failing('rate_limit', '120'));
    await s.run();
    s.secondStream.mockRejectedValue(new ProviderError('provider', 'down'));
    await expect(s.run()).rejects.toMatchObject({ kind: 'rate_limit', retryAfter: '120' });
  });
  it('forgets cooldowns when models are refreshed', async () => {
    const s = setup(true, failing('rate_limit', '120'));
    await s.run();
    (s.provider as any).registry.adapters = [];
    await s.provider.refresh();
    expect((s.provider as any).cooling.size).toBe(0);
  });
});

it('counts tool definitions against the input limit', async () => {
  const s = setup(true, async () => {});
  const tools = [{ name: 'big', description: 'x'.repeat(8000), inputSchema: { type: 'object', properties: {} } }];
  const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) } as any;
  await expect(s.provider.provideLanguageModelChatResponse({ id: first.id } as any, [], { toolMode: 1, tools } as any, { report: s.report }, token)).rejects.toMatchObject({ message: 'Request exceeds this model’s input limit.' });
  expect(s.adapters.openrouter.stream).not.toHaveBeenCalled();
});

it('treats a Kilo rate limit as covering every Kilo model', async () => {
  const one: Model = { ...first, id: 'kilo:one', provider: 'kilo', remoteId: 'one' };
  const two: Model = { ...one, id: 'kilo:two', remoteId: 'two' };
  const kiloStream = vi.fn(async () => { throw new ProviderError('rate_limit', 'quota'); });
  const otherStream = vi.fn(async () => {});
  const adapters: Record<string, object> = {
    kilo: { id: 'kilo', label: 'Kilo', discover: async () => [one, two], stream: kiloStream },
    llm7: { id: 'llm7', label: 'LLM7', discover: async () => [second], stream: otherStream }
  };
  const provider = new FreeLanguageModelProvider({ get: (id: string) => adapters[id] } as any, { get: async () => undefined } as any, () => 1000, () => true, () => [one.id, two.id, second.id]);
  (provider as any).models = new Map([one, two, second].map(m => [m.id, m]));
  const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) } as any;
  await provider.provideLanguageModelChatResponse({ id: one.id } as any, [], { toolMode: 1 } as any, { report: vi.fn() }, token);
  expect(kiloStream).toHaveBeenCalledTimes(1);
  expect(otherStream).toHaveBeenCalledOnce();
});
