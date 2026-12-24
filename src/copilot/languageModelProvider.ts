import * as vscode from 'vscode';
import type { ChatMessage, Model } from '../types';
import { ProviderError } from '../types';
import type { ProviderRegistry } from '../providers/providerRegistry';
import type { CredentialManager } from '../services/credentialManager';

export function convertMessages(messages: readonly vscode.LanguageModelChatRequestMessage[], systemPrompt?: string): ChatMessage[] {
  const result: ChatMessage[] = systemPrompt ? [{ role: 'system', content: systemPrompt }] : [];
  for (const message of messages) {
    const role = message.role === vscode.LanguageModelChatMessageRole.Assistant ? 'assistant' : 'user';
    let content = '';
    const calls: NonNullable<ChatMessage['tool_calls']> = [];
    const results: ChatMessage[] = [];
    for (const part of message.content) {
      if (part instanceof vscode.LanguageModelTextPart) content += part.value;
      else if (part instanceof vscode.LanguageModelToolCallPart) calls.push({ id: part.callId, type: 'function', function: { name: part.name, arguments: JSON.stringify(part.input) } });
      else if (part instanceof vscode.LanguageModelToolResultPart) results.push({ role: 'tool', tool_call_id: part.callId, content: part.content.map(item => item instanceof vscode.LanguageModelTextPart ? item.value : '').join('') });
      else throw new ProviderError('protocol', 'This model supports text and tools only.');
    }
    if (content || calls.length) result.push({ role, content: content || null, ...(calls.length ? { tool_calls: calls } : {}) });
    result.push(...results);
  }
  return result;
}
export function approximateTokens(text: string): number {
  // Rough budget: 4 UTF-8 bytes per token, plus 1 token. Exact counts vary by model.
  return Math.max(1, Math.ceil(Buffer.byteLength(text, 'utf8') / 4) + 1);
}
function timedSignal(token: vscode.CancellationToken, timeoutMs: number) {
  const controller = new AbortController();
  const subscription = token.onCancellationRequested(() => controller.abort());
  if (token.isCancellationRequested) controller.abort();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  return { signal: controller.signal, dispose: () => { clearTimeout(timeout); subscription.dispose(); } };
}
export class FreeLanguageModelProvider implements vscode.LanguageModelChatProvider {
  private models = new Map<string, Model>();
  private readonly change = new vscode.EventEmitter<void>();
  readonly onDidChangeLanguageModelChatInformation = this.change.event;
  constructor(private readonly registry: ProviderRegistry, private readonly credentials: CredentialManager, private readonly timeoutMs: () => number) {}
  async refresh(): Promise<Record<string, string>> {
    const discovered = new Map<string, Model>();
    const statuses: Record<string, string> = {};
    await Promise.all(this.registry.adapters.map(async adapter => {
      const timed = timedSignal(new vscode.CancellationTokenSource().token, this.timeoutMs());
      try {
        const key = await this.credentials.get(adapter.id);
        if (adapter.requiresKey && !key) { statuses[adapter.id] = 'API key required'; return; }
        const models = await adapter.discover(key, timed.signal);
        for (const model of models) discovered.set(model.id, model);
        statuses[adapter.id] = models.length ? `${models.length} verified free models` : 'No eligible free models in live catalog';
      } catch (error) { statuses[adapter.id] = error instanceof ProviderError ? `${error.kind}: ${error.message}` : 'Catalog unavailable'; }
      finally { timed.dispose(); }
    }));
    this.models = discovered; this.change.fire(); return statuses;
  }
  list() { return [...this.models.values()]; }
  provideLanguageModelChatInformation(): vscode.LanguageModelChatInformation[] {
    return this.list().map(m => ({ id: m.id, name: m.name, family: m.remoteId, version: '1', maxInputTokens: m.maxInputTokens, maxOutputTokens: m.maxOutputTokens, capabilities: { toolCalling: m.tools }, detail: m.detail, tooltip: `${m.detail}. Requests are sent to ${this.registry.get(m.provider).label}.` }));
  }
  async provideLanguageModelChatResponse(info: vscode.LanguageModelChatInformation, messages: readonly vscode.LanguageModelChatRequestMessage[], options: vscode.ProvideLanguageModelChatResponseOptions, progress: vscode.Progress<vscode.LanguageModelResponsePart>, token: vscode.CancellationToken): Promise<void> {
    const model = this.models.get(info.id);
    if (!model) throw new ProviderError('provider', 'Model is unavailable. Refresh Models to verify it again.');
    const adapter = this.registry.get(model.provider), key = await this.credentials.get(model.provider);
    if (adapter.requiresKey && !key) throw new ProviderError('auth', 'Configure the provider API key first.');
    const verification = timedSignal(token, this.timeoutMs());
    let current: Model | undefined;
    try { current = (await adapter.discover(key, verification.signal)).find(item => item.id === model.id && item.remoteId === model.remoteId); }
    finally { verification.dispose(); }
    if (!current) throw new ProviderError('provider', 'Model is no longer verified free or available. Refresh Models.');
    if (options.tools?.length && !current.tools) throw new ProviderError('protocol', 'This model does not support tools.');
    const tools = (options.tools ?? []).map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema ?? { type: 'object', properties: {} } } }));
    const choice = options.toolMode === vscode.LanguageModelChatToolMode.Required ? 'required' : undefined;
    const input = convertMessages(messages, typeof options.modelOptions?.systemPrompt === 'string' ? options.modelOptions.systemPrompt : undefined);
    const timed = timedSignal(token, this.timeoutMs());
    try { await adapter.stream(model, input, tools, choice, key, timed.signal, part => {
      if (part.text) progress.report(new vscode.LanguageModelTextPart(part.text));
      if (part.call) progress.report(new vscode.LanguageModelToolCallPart(part.call.id, part.call.name, part.call.input));
    }); }
    catch (error) { if (timed.signal.aborted) throw new ProviderError(token.isCancellationRequested ? 'cancelled' : 'timeout', token.isCancellationRequested ? 'Request cancelled.' : 'Provider request timed out.'); throw error; }
    finally { timed.dispose(); }
  }
  async provideTokenCount(_model: vscode.LanguageModelChatInformation, text: string | vscode.LanguageModelChatRequestMessage): Promise<number> {
    return approximateTokens(typeof text === 'string' ? text : text.content.map(p => p instanceof vscode.LanguageModelTextPart ? p.value : JSON.stringify(p)).join(''));
  }
  dispose() { this.change.dispose(); }
}
