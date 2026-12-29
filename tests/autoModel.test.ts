import { describe, it, expect, vi, afterEach } from 'vitest';
vi.mock('vscode', () => ({
  EventEmitter: class { event = () => ({ dispose() {} }); fire() {} dispose() {} },
  LanguageModelChatToolMode: { Auto: 1, Required: 2 },
  CancellationTokenSource: class { token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) }; },
  LanguageModelTextPart: class { constructor(public value: string) {} },
  LanguageModelToolCallPart: class { constructor(public callId: string, public name: string, public input: object) {} },
  window: { showInformationMessage: vi.fn() }
}));
import * as vscode from 'vscode';
import { FreeLanguageModelProvider } from '../src/copilot/languageModelProvider';
import { ChatSseParser, type StreamPart } from '../src/providers/openAICompatible';
import { ProviderError, type Model } from '../src/types';

const first: Model = { id: 'openrouter:first', provider: 'openrouter', remoteId: 'first', name: 'First', maxInputTokens: 1000, maxOutputTokens: 100, tools: true, detail: '' };
const second: Model = { ...first, id: 'llm7:second', provider: 'llm7', remoteId: 'second', name: 'Second', maxInputTokens: 5000, maxOutputTokens: 200 };
type Stream = (emit: (part: StreamPart) => void, signal: AbortSignal, messages: any[]) => Promise<void>;
const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) } as any;

function setup(one: Stream, two: Stream = async emit => emit({ text: 'done' }), priority: string[] = []) {
  const adapter = (model: Model, run: Stream) => ({ id: model.provider, label: model.provider, requiresKey: false, discover: async () => [model], stream: vi.fn(async (_m, messages, _t, _c, _k, signal, emit) => run(emit, signal, messages)) });
  const adapters = { openrouter: adapter(first, one), llm7: adapter(second, two) } as any;
  const provider = new FreeLanguageModelProvider({ get: (id: string) => adapters[id] } as any, { get: async () => undefined } as any, () => 1000, () => true, () => priority);
  (provider as any).models = new Map([[first.id, first], [second.id, second]]);
  const report = vi.fn();
  const run = (id = 'free-llm-auto') => provider.provideLanguageModelChatResponse({ id } as any, [], { toolMode: 1 } as any, { report }, token);
  const text = () => report.mock.calls.map(call => call[0].value).join('');
  return { run, report, text, adapters, provider };
}
afterEach(() => { vi.useRealTimers(); vi.mocked(vscode.window.showInformationMessage).mockClear(); });

describe('Auto model', () => {
  it('is listed first with the largest limits', () => {
    const s = setup(async () => {});
    (s.provider as any).registry.get = () => ({ label: 'Test' });
    const [auto, ...rest] = s.provider.provideLanguageModelChatInformation();
    expect(auto).toMatchObject({ id: 'free-llm-auto', maxInputTokens: 5000, maxOutputTokens: 200 });
    expect(rest).toHaveLength(2);
  });
  const autoLimit = (...models: Partial<Model>[]) => {
    const s = setup(async () => {});
    (s.provider as any).registry.get = () => ({ label: 'Test' });
    (s.provider as any).models = new Map(models.map((model, i) => [`${i}`, { ...first, id: `${i}`, ...model }]));
    return s.provider.provideLanguageModelChatInformation()[0].maxInputTokens;
  };
  it('ignores the limit of a model without tools', () => {
    expect(autoLimit({ maxInputTokens: 100_000 }, { maxInputTokens: 900_000, tools: false })).toBe(100_000);
  });
  it('advertises a size that a second provider also accepts', () => {
    expect(autoLimit({ provider: 'gemini', maxInputTokens: 1_000_000 }, { provider: 'kilo', maxInputTokens: 200_000 })).toBe(200_000);
  });
  it('follows Model priority and stays quiet when nothing failed', async () => {
    const s = setup(async emit => emit({ text: 'one' }), async emit => emit({ text: 'two' }), [second.id]);
    await s.run();
    expect(s.text()).toBe('two');
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
  });
  it('switches when the first model is out of quota', async () => {
    const s = setup(async () => { throw new ProviderError('rate_limit', 'quota'); }, undefined, [first.id]);
    await s.run();
    expect(s.text()).toBe('done');
    expect(vscode.window.showInformationMessage).toHaveBeenCalledOnce();
  });
});

describe('interrupted answers', () => {
  it('asks the next model to continue a partial Chat answer', async () => {
    let sent: any[] = [];
    const s = setup(async emit => { emit({ text: 'Hello ' }); throw new ProviderError('rate_limit', 'quota'); }, async (emit, _signal, messages) => { sent = messages; emit({ text: 'world' }); });
    await s.run(first.id);
    expect(s.text()).toBe('Hello world');
    expect(sent.at(-2)).toEqual({ role: 'assistant', content: 'Hello ' });
    expect(sent.at(-1).role).toBe('user');
  });
  it('does not switch after a tool call was reported', async () => {
    const s = setup(async emit => { emit({ call: { id: '1', name: 'run', input: {} } }); throw new ProviderError('provider', 'down'); });
    await expect(s.run(first.id)).rejects.toMatchObject({ kind: 'provider' });
    expect(s.adapters.llm7.stream).not.toHaveBeenCalled();
  });
});

// Waits between steps, and stops like a real request when the signal is aborted.
const slow = (steps: StreamPart[], gapMs: number): Stream => async (emit, signal) => {
  for (const part of steps) {
    await vi.advanceTimersByTimeAsync(gapMs);
    if (signal.aborted) throw new ProviderError('cancelled', 'aborted');
    emit(part);
  }
};
describe('request timeout', () => {
  it('does not cut off an answer that is still arriving', async () => {
    vi.useFakeTimers();
    const s = setup(slow([{ progress: true }, { progress: true }, { text: 'a' }, { text: 'b' }], 800));
    await s.run(first.id);
    expect(s.text()).toBe('ab');
    expect(s.adapters.llm7.stream).not.toHaveBeenCalled();
  });
  it('switches when a model sends nothing', async () => {
    vi.useFakeTimers();
    const s = setup(slow([{ text: 'late' }], 1500));
    await s.run(first.id);
    expect(s.text()).toBe('done');
  });
});

describe('stream parsing', () => {
  const parse = (payload: object) => { const parts: StreamPart[] = []; new ChatSseParser(part => parts.push(part)).push(`data: ${JSON.stringify(payload)}\n\n`); return parts; };
  it('reports reasoning as progress', () => {
    expect(parse({ choices: [{ delta: { reasoning: 'thinking' } }] })).toEqual([{ progress: true }]);
  });
  it('treats a quota error inside the stream as a rate limit', () => {
    expect(() => parse({ error: { code: 429 } })).toThrow(expect.objectContaining({ kind: 'rate_limit' }));
  });
});
