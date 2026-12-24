import { it, expect, vi } from 'vitest';
let receive: ((message: unknown) => void) | undefined;
const values: Record<string, unknown> = { modelPriority: [], autocompleteModel: '' };
const config = { get: (name: string, fallback: unknown) => values[name] ?? fallback, update: vi.fn(async (name: string, value: unknown) => { values[name] = value; }) };
const postMessage = vi.fn(async (_message: any) => true);
const openExternal = vi.hoisted(() => vi.fn(async (_uri: unknown) => true));
const preferences = { enabled: () => Boolean(values.autocompleteEnabled), model: () => String(values.autocompleteModel ?? ''), setEnabled: vi.fn(async (value: boolean) => { values.autocompleteEnabled = value; }), setModel: vi.fn(async (value: string) => { values.autocompleteModel = value; }) };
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
const models = ['a', 'b', 'c'].map(id => ({ id, provider: 'openrouter', remoteId: id, name: id, maxInputTokens: 100, maxOutputTokens: 10, tools: false, detail: '' })) as Model[];
it('saves a complete reordered list and makes its top model the autocomplete primary', async () => {
  const panel = new ProviderPanel(new ProviderRegistry(), { get: async () => undefined } as any, { list: () => models } as any, preferences as any, timeout as any);
  panel.show();
  receive?.({ type: 'priority', order: ['c', 'a', 'b'] });
  await (panel as any).queue;
  expect(values.modelPriority).toEqual(['c', 'a', 'b']);
  expect(values.autocompleteModel).toBe('c');
  const state = postMessage.mock.calls.map(call => call[0]).find(message => message.type === 'state');
  expect(state?.autocompleteModels.map((model: { id: string }) => model.id)).toEqual(['c', 'a', 'b']);
});

it('accepts a reordered subset when the live catalog changes', async () => {
  const panel = new ProviderPanel(new ProviderRegistry(), { get: async () => undefined } as any, { list: () => models } as any, preferences as any, timeout as any);
  panel.show();
  receive?.({ type: 'priority', order: ['b', 'a'] });
  await (panel as any).queue;
  expect(values.modelPriority).toEqual(['b', 'a', 'c']);
  expect(values.autocompleteModel).toBe('b');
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
