import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => ({
  EventEmitter: class { event = () => ({ dispose() {} }); fire() {} dispose() {} },
  LanguageModelChatToolMode: { Auto: 1, Required: 2 },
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
  return { run, report, secondStream, adapters };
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
  it('does not switch after text has streamed', async () => {
    const s = setup(true, async emit => { emit({ text: 'partial' }); throw new ProviderError('rate_limit', 'quota'); });
    await expect(s.run()).rejects.toMatchObject({ kind: 'rate_limit' });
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
