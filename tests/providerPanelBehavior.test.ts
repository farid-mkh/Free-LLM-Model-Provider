import { it, expect, vi } from 'vitest';
let receive: ((message: unknown) => void) | undefined;
const values: Record<string, unknown> = { modelPriority: [], autocompleteModel: '' };
const config = { get: (name: string, fallback: unknown) => values[name] ?? fallback, update: vi.fn(async (name: string, value: unknown) => { values[name] = value; }) };
const postMessage = vi.fn(async (_message: any) => true);
const openExternal = vi.hoisted(() => vi.fn(async (_uri: unknown) => true));
const preferences = { enabled: () => Boolean(values.autocompleteEnabled), model: () => String(values.autocompleteModel ?? ''), setEnabled: vi.fn(async (value: boolean) => { values.autocompleteEnabled = value; }), setModel: vi.fn(async (value: string) => { values.autocompleteModel = value; }), toolModel: () => String(values.toolModel ?? ''), setToolModel: async (value: string) => { values.toolModel = value; } };
const timeout = { value: () => Number(values.timeoutMs ?? 60_000), set: vi.fn(async (value: number) => { values.timeoutMs = value; }) };
vi.mock('vscode', () => ({
  ViewColumn: { One: 1 }, ConfigurationTarget: { Global: 1 },
  Uri: { parse: (value: string) => value }, env: { openExternal },
  workspace: { getConfiguration: () => config },
  window: { createWebviewPanel: () => ({ webview: { cspSource: 'vscode-resource:', html: '', postMessage, onDidReceiveMessage: (callback: (message: unknown) => void) => { receive = callback; } }, onDidDispose: () => {}, reveal: () => {}, dispose: () => {} }) }
}));
import { ProviderPanel } from '../src/ui/providerPanel';
import { ProviderRegistry } from '../src/providers/providerRegistry';
import type { Model } from '../src/types';
import { ProviderError } from '../src/types';
const models = ['a', 'b', 'c'].map(id => ({ id, provider: 'openrouter', remoteId: id, name: id, maxInputTokens: 100, maxOutputTokens: 10, tools: false, detail: '' })) as Model[];
it('saves a complete reordered list without changing the autocomplete model', async () => {
  const panel = new ProviderPanel(new ProviderRegistry(), { get: async () => undefined } as any, { list: () => models } as any, preferences as any, timeout as any);
  panel.show();
  receive?.({ type: 'priority', order: ['c', 'a', 'b'] });
  await (panel as any).queue;
  expect(values.modelPriority).toEqual(['c', 'a', 'b']);
  expect(values.autocompleteModel).toBe('');
  const state = postMessage.mock.calls.map(call => call[0]).find(message => message.type === 'state');
  expect(state?.autocompleteModels.map((model: { id: string }) => model.id)).toEqual(['c', 'a', 'b']);
});

it('accepts a reordered subset when the live catalog changes', async () => {
  const panel = new ProviderPanel(new ProviderRegistry(), { get: async () => undefined } as any, { list: () => models } as any, preferences as any, timeout as any);
  panel.show();
  receive?.({ type: 'priority', order: ['b', 'a'] });
  await (panel as any).queue;
  expect(values.modelPriority).toEqual(['b', 'a', 'c']);
  expect(values.autocompleteModel).toBe('');
});

it('keeps the autocomplete toggle enabled when its saved model is temporarily unavailable', async () => {
  values.autocompleteModel = 'a'; values.autocompleteEnabled = true;
  postMessage.mockClear();
  const panel = new ProviderPanel(new ProviderRegistry(), { get: async () => undefined } as any, { list: () => [] } as any, preferences as any, timeout as any);
  panel.show();
  await (panel as any).publish();
  const state = postMessage.mock.calls.map(call => call[0]).find(message => message.type === 'state');
  expect(state?.autocompleteEnabled).toBe(true);
  expect(state?.autocompleteModel).toBe('a');
  expect(state?.autocompleteModelAvailable).toBe(false);
  receive?.({ type: 'autocomplete', enabled: false, modelId: 'a' });
  await (panel as any).queue;
  receive?.({ type: 'autocomplete', enabled: true, modelId: 'a' });
  await (panel as any).queue;
  expect(values.autocompleteEnabled).toBe(true);
  expect(values.autocompleteModel).toBe('a');
});

it('persists autocomplete enabled even when no first model has been selected', async () => {
  values.autocompleteModel = ''; values.autocompleteEnabled = false;
  postMessage.mockClear();
  const panel = new ProviderPanel(new ProviderRegistry(), { get: async () => undefined } as any, { list: () => [] } as any, preferences as any, timeout as any);
  panel.show();
  receive?.({ type: 'autocomplete', enabled: true, modelId: '' });
  await (panel as any).queue;
  expect(values.autocompleteEnabled).toBe(true);
  const state = postMessage.mock.calls.map(call => call[0]).find(message => message.type === 'state');
  expect(state?.autocompleteEnabled).toBe(true);
  expect(state?.autocompleteModel).toBe('');
});

it('saves a valid timeout and publishes it for the panel', async () => {
  postMessage.mockClear();
  const panel = new ProviderPanel(new ProviderRegistry(), { get: async () => undefined } as any, { list: () => [] } as any, preferences as any, timeout as any);
  panel.show();
  receive?.({ type: 'timeout', value: 45_000 });
  await (panel as any).queue;
  expect(timeout.set).toHaveBeenCalledWith(45_000);
  const state = postMessage.mock.calls.map(call => call[0]).find(message => message.type === 'state');
  expect(state?.timeoutMs).toBe(45_000);
});

it('rejects invalid timeouts', async () => {
  timeout.set.mockClear();
  const panel = new ProviderPanel(new ProviderRegistry(), { get: async () => undefined } as any, { list: () => [] } as any, preferences as any, timeout as any);
  panel.show();
  receive?.({ type: 'timeout', value: 500 });
  await (panel as any).queue;
  expect(timeout.set).not.toHaveBeenCalled();
});

it('opens only a registered provider key page', async () => {
  openExternal.mockClear();
  const panel = new ProviderPanel(new ProviderRegistry(), { get: async () => undefined } as any, { list: () => [] } as any, preferences as any, timeout as any);
  panel.show();
  receive?.({ type: 'openKeyPage', provider: 'groq' });
  await (panel as any).queue;
  expect(openExternal).toHaveBeenCalledWith('https://console.groq.com/keys');
  receive?.({ type: 'openKeyPage', provider: 'https://evil.example' });
  await (panel as any).queue;
  expect(openExternal).toHaveBeenCalledTimes(1);
});

function keyPanel(discovered: Model[], refreshed: Model[]) {
  let saved = 'previous-key';
  let listed: Model[] = [];
  const credentials = { get: vi.fn(async () => saved), set: vi.fn(async (_provider: string, key: string) => { saved = key; }), remove: vi.fn(async () => { saved = ''; }) };
  const adapter = { id: 'openrouter', label: 'OpenRouter', requiresKey: true, status: 'Key required', discover: vi.fn(async () => discovered) };
  const registry = { adapters: [adapter], get: () => adapter };
  const modelsProvider = { list: () => listed, refresh: vi.fn(async () => { listed = saved === 'new-key' ? refreshed : []; return { openrouter: listed.length ? '1 verified free models' : 'No eligible free models in live catalog' }; }) };
  const panel = new ProviderPanel(registry as any, credentials as any, modelsProvider as any, preferences as any, timeout as any);
  postMessage.mockClear(); panel.show();
  return { panel, credentials, adapter, modelsProvider, saved: () => saved };
}

it('does not save a key when the provider exposes no eligible models', async () => {
  const setup = keyPanel([], []);
  receive?.({ type: 'save', provider: 'openrouter', key: 'new-key' });
  await (setup.panel as any).queue;
  expect(setup.adapter.discover).toHaveBeenCalledWith('new-key', expect.any(AbortSignal));
  expect(setup.credentials.set).not.toHaveBeenCalled();
  expect(setup.saved()).toBe('previous-key');
  expect(postMessage.mock.calls.some(call => call[0].type === 'notice' && call[0].text.includes('was not saved'))).toBe(true);
});

it('keeps the previous key after an authentication error', async () => {
  const setup = keyPanel([], []);
  setup.adapter.discover.mockRejectedValueOnce(new ProviderError('auth', 'Provider rejected the API key.'));
  receive?.({ type: 'save', provider: 'openrouter', key: 'new-key' });
  await (setup.panel as any).queue;
  expect(setup.credentials.set).not.toHaveBeenCalled();
  expect(setup.saved()).toBe('previous-key');
  expect(postMessage.mock.calls.some(call => call[0].type === 'notice' && call[0].text.includes('rejected the API key'))).toBe(true);
});

it('saves a key and reports the exact available model names', async () => {
  const setup = keyPanel([models[0]], [models[0]]);
  receive?.({ type: 'save', provider: 'openrouter', key: 'new-key' });
  await (setup.panel as any).queue;
  expect(setup.saved()).toBe('new-key');
  expect(postMessage.mock.calls.some(call => call[0].type === 'keySaved')).toBe(true);
  expect(postMessage.mock.calls.some(call => call[0].type === 'notice' && call[0].text.includes('available: a.'))).toBe(true);
  const state = postMessage.mock.calls.map(call => call[0]).find(message => message.type === 'state');
  expect(state?.providers[0].models).toEqual(['a']);
});

it('restores the previous key when refresh yields no models after validation', async () => {
  const setup = keyPanel([models[0]], []);
  receive?.({ type: 'save', provider: 'openrouter', key: 'new-key' });
  await (setup.panel as any).queue;
  expect(setup.saved()).toBe('previous-key');
  expect(setup.modelsProvider.refresh).toHaveBeenCalledTimes(2);
  expect(postMessage.mock.calls.some(call => call[0].type === 'keySaved')).toBe(false);
});

it.each([
  ['gemini', undefined, false], ['gemini', 'This project has no billing', true],
  ['groq', undefined, false], ['groq', 'This account is on the Free plan', true]
])('saves a %s key only after confirmation (%s)', async (id, choice, accepted) => {
  const vscode = await import('vscode');
  (vscode.window as any).showWarningMessage = vi.fn(async () => choice);
  let saved = '';
  const flags = new Map<string, unknown>();
  const state = { get: (key: string) => flags.get(key), update: async (key: string, value: unknown) => { flags.set(key, value); } };
  const model = { ...models[0], provider: id } as Model;
  const adapter = { id, label: id, requiresKey: true, status: '', discover: async () => [model] };
  const credentials = { get: async () => saved, set: async (_p: string, key: string) => { saved = key; }, remove: async () => { saved = ''; } };
  const provider = { list: () => saved ? [model] : [], refresh: async () => ({}) };
  const panel = new ProviderPanel({ adapters: [adapter], get: () => adapter } as any, credentials as any, provider as any, preferences as any, timeout as any, 'test', state as any);
  panel.show();
  receive?.({ type: 'save', provider: id, key: 'new-key' });
  await (panel as any).queue;
  expect(saved).toBe(accepted ? 'new-key' : '');
  expect(flags.get(`${id}.freeTierConfirmed`) === true).toBe(accepted);
  receive?.({ type: 'remove', provider: id });
  await (panel as any).queue;
  expect([saved, flags.get(`${id}.freeTierConfirmed`) === true]).toEqual(['', false]);
});

it('switches only keyless opt-in providers on and off', async () => {
  const flags = new Map<string, unknown>();
  const state = { get: (key: string) => flags.get(key), update: async (key: string, value: unknown) => { flags.set(key, value); } };
  const panel = new ProviderPanel(new ProviderRegistry(), { get: async () => undefined } as any, { list: () => [], refresh: async () => ({}) } as any, preferences as any, timeout as any, 'test', state as any);
  panel.show();
  receive?.({ type: 'enable', provider: 'kilo', enabled: true });
  receive?.({ type: 'enable', provider: 'groq', enabled: true });
  await (panel as any).queue;
  expect([...flags]).toEqual([['provider.kilo.enabled', true]]);
});

it('saves the autocomplete and tools models without touching the priority order', async () => {
  values.modelPriority = ['b', 'a', 'c'];
  const panel = new ProviderPanel(new ProviderRegistry(), { get: async () => undefined } as any, { list: () => models } as any, preferences as any, timeout as any);
  panel.show();
  receive?.({ type: 'autocomplete', enabled: true, modelId: 'c' });
  receive?.({ type: 'toolModel', modelId: 'a' });
  receive?.({ type: 'toolModel', modelId: 'not-listed' });
  await (panel as any).queue;
  expect(values.modelPriority).toEqual(['b', 'a', 'c']);
  expect([values.autocompleteModel, values.toolModel]).toEqual(['c', 'a']);
});

it('saves the benchmark order when the button is clicked', async () => {
  const listed = [{ ...models[0], id: 'openrouter:x', provider: 'openrouter', remoteId: 'unknown/x:free' }, { ...models[0], id: 'openrouter:g', provider: 'openrouter', remoteId: 'z-ai/glm-5.3:free' }] as Model[];
  values.modelPriority = ['openrouter:x', 'openrouter:g'];
  const panel = new ProviderPanel(new ProviderRegistry(), { get: async () => undefined } as any, { list: () => listed } as any, preferences as any, timeout as any);
  panel.show();
  receive?.({ type: 'benchmarkSort' });
  await (panel as any).queue;
  expect(values.modelPriority).toEqual(['openrouter:g', 'openrouter:x']);
});
