import * as vscode from 'vscode';
import type { ChatMessage, Model } from '../types';
import { ProviderError } from '../types';
import type { ProviderAdapter } from '../providers/baseProvider';
import type { ProviderRegistry } from '../providers/providerRegistry';
import type { CredentialManager } from '../services/credentialManager';
import { sortByBenchmarks } from '../services/benchmarkOrder';

// Files that carry content the model would silently miss. Other data, such as cache markers, is internal and ignored.
const unsupportedFile = /^(application\/(pdf|msword|zip|vnd\.(openxmlformats|ms-|oasis\.))|audio\/|video\/)/;
const isText = (mimeType: string) => /^(text\/|application\/json\b)/.test(mimeType);

// Text carried by a part.
function textOf(part: unknown): string {
  if (part instanceof vscode.LanguageModelTextPart) return part.value;
  if (!(part instanceof vscode.LanguageModelDataPart)) return '';
  if (part.mimeType.startsWith('image/')) throw new ProviderError('protocol', 'Images are not supported by these models. Remove the image or choose another model.');
  if (unsupportedFile.test(part.mimeType)) throw new ProviderError('protocol', `These models accept only text, so the attached file (${part.mimeType}) cannot be sent. Remove it or paste its text.`);
  return isText(part.mimeType) ? Buffer.from(part.data).toString('utf8') : '';
}
// A tool's file is replaced by a note, because an error would block every later request in the chat.
function toolResultText(part: unknown): string {
  return part instanceof vscode.LanguageModelDataPart && unsupportedFile.test(part.mimeType) ? `[File not sent (${part.mimeType}): only text is supported]` : textOf(part);
}

export function convertMessages(messages: readonly vscode.LanguageModelChatRequestMessage[], systemPrompt?: string): ChatMessage[] {
  const result: ChatMessage[] = systemPrompt ? [{ role: 'system', content: systemPrompt }] : [];
  for (const message of messages) {
    const role = message.role === vscode.LanguageModelChatMessageRole.Assistant ? 'assistant' : 'user';
    let content = '';
    const calls: NonNullable<ChatMessage['tool_calls']> = [];
    const results: ChatMessage[] = [];
    for (const part of message.content) {
      if (part instanceof vscode.LanguageModelToolCallPart) calls.push({ id: part.callId, type: 'function', function: { name: part.name, arguments: JSON.stringify(part.input) } });
      else if (part instanceof vscode.LanguageModelToolResultPart) results.push({ role: 'tool', tool_call_id: part.callId, content: part.content.map(toolResultText).join('') });
      else content += textOf(part);
    }
    const own: ChatMessage[] = content || calls.length ? [{ role, content: content || null, ...(calls.length ? { tool_calls: calls } : {}) }] : [];
    // Tool results must directly follow the assistant's tool calls, so they go before any user text.
    result.push(...(role === 'user' ? [...results, ...own] : [...own, ...results]));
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
  let timeout = setTimeout(() => controller.abort(), timeoutMs);
  // Called whenever the provider sends data, so the limit applies to silence and not to a long answer.
  const extend = () => { clearTimeout(timeout); timeout = setTimeout(() => controller.abort(), timeoutMs); };
  return { signal: controller.signal, extend, dispose: () => { clearTimeout(timeout); subscription.dispose(); } };
}
export function orderFallbackModels(models: Model[], priority: readonly string[]): Model[] {
  const rank = new Map(priority.map((id, index) => [id, index]));
  return models.map((model, index) => ({ model, index })).sort((a, b) => (rank.get(a.model.id) ?? Infinity) - (rank.get(b.model.id) ?? Infinity) || a.index - b.index).map(item => item.model);
}

/** Set for this extension's own requests, which also work when models are hidden from Chat. */
export interface ToolRequest { onModel?(name: string, providerLabel: string): void; onTruncated?(): void }

export type RequestSource = 'chat' | 'autocomplete' | 'tool';
export interface TokenRecord {
  model: Model; source: RequestSource; input: number; output: number;
  /** True when the provider did not report counts. */
  estimated: boolean;
  /** Estimated parts of the input, to show what makes requests large. */
  breakdown: { toolDefinitions: number; toolResults: number; messages: number };
}
export interface TokenTotal { model: Model; requests: number; input: number; output: number; estimated: boolean; bySource: Record<RequestSource, number>; last: TokenRecord }

/** The picker entry that chooses a model for each request. Real model IDs start with their provider. */
export const autoModelId = 'free-llm-auto';
const continuePrompt = 'Your answer above was interrupted. Continue exactly where it stopped, without repeating any of it.';
const discoveryTtlMs = 5 * 60_000;
// Below this, a second provider is too small to be worth shrinking Auto's input limit for.
const minAutoInput = 32_000;
// The largest size that two providers accept, so a long chat still has somewhere to switch to.
function autoInputLimit(models: Model[]): number {
  const best = new Map<Model['provider'], number>();
  for (const model of models) best.set(model.provider, Math.max(best.get(model.provider) ?? 0, model.maxInputTokens));
  const [largest, second = 0] = [...best.values()].sort((a, b) => b - a);
  return second >= minAutoInput ? second : largest;
}
// How long to skip a model that no provider will serve with data collection denied.
const unservedMs = 10 * 60_000;
const defaultCooldownMs = 60_000;
const maxCooldownMs = 60 * 60_000;
// Each timeout costs a full request timeout, so stop trying after this many.
const maxTimeouts = 2;
function cooldownMs(retryAfter: string | undefined): number {
  if (!retryAfter) return defaultCooldownMs;
  const seconds = Number(retryAfter);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now();
  return ms > 0 ? Math.min(ms, maxCooldownMs) : defaultCooldownMs;
}

export class FreeLanguageModelProvider implements vscode.LanguageModelChatProvider {
  private models = new Map<string, Model>();
  private readonly change = new vscode.EventEmitter<void>();
  private readonly discovery = new Map<string, { at: number; key: string | undefined; models: Model[] }>();
  private readonly cooling = new Map<string, number>();
  private readonly unserved = new Map<string, number>();
  readonly onDidChangeLanguageModelChatInformation = this.change.event;
  private readonly statusChange = new vscode.EventEmitter<void>();
  readonly onDidChangeStatus = this.statusChange.event;
  private lastStatuses: Record<string, string> = {};
  private readonly tokens = new Map<string, TokenTotal>();
  private readonly tokenUse = new vscode.EventEmitter<TokenRecord>();
  readonly onDidUseTokens = this.tokenUse.event;
  private readonly attemptFailure = new vscode.EventEmitter<string>();
  /** One line for each model that failed a request, for the diagnostics log. */
  readonly onDidFailAttempt = this.attemptFailure.event;
  /** Totals for each model that answered since VS Code started. */
  tokenTotals(): TokenTotal[] { return [...this.tokens.values()]; }
  private recordTokens(record: TokenRecord) {
    const total = this.tokens.get(record.model.id) ?? { model: record.model, requests: 0, input: 0, output: 0, estimated: false, bySource: { chat: 0, autocomplete: 0, tool: 0 }, last: record };
    total.requests++; total.input += record.input; total.output += record.output; total.estimated ||= record.estimated; total.bySource[record.source]++; total.last = record;
    this.tokens.set(record.model.id, total);
    this.tokenUse.fire(record);
  }
  statuses(): Readonly<Record<string, string>> { return this.lastStatuses; }
  cooldowns(): { model: Model; until: number }[] {
    return this.list().flatMap(model => { const until = this.cooling.get(model.id) ?? 0; return until > Date.now() ? [{ model, until }] : []; });
  }
  providerLabel(id: Model['provider']): string { return this.registry.get(id).label; }
  constructor(private readonly registry: ProviderRegistry, private readonly credentials: CredentialManager, private readonly timeoutMs: () => number, private readonly fallbackEnabled: () => boolean = () => true, private readonly modelPriority: () => string[] = () => [], private readonly showInCopilot: () => boolean = () => true, private readonly noTraining: () => boolean = () => false) {}
  async refresh(keepCooldowns = false): Promise<Record<string, string>> {
    const discovered = new Map<string, Model>();
    const statuses: Record<string, string> = {};
    const found = new Map<string, Model[]>();
    if (!keepCooldowns) { this.cooling.clear(); this.unserved.clear(); }
    await Promise.all(this.registry.adapters.map(async adapter => {
      const timed = timedSignal(new vscode.CancellationTokenSource().token, this.timeoutMs());
      try {
        const key = await this.credentials.get(adapter.id);
        if (adapter.requiresKey && !key) { statuses[adapter.id] = 'API key required'; return; }
        this.discovery.delete(adapter.id);
        if (adapter.optIn && !adapter.enabled?.()) { statuses[adapter.id] = 'Off'; return; }
        const models = await this.discover(adapter, key, timed.signal);
        found.set(adapter.id, models);
        statuses[adapter.id] = adapter.id === 'ollama'
          ? (models.length ? `${models.length} installed local models ready` : 'No local chat models installed. Pull a model with Ollama, then refresh.')
          : (models.length ? (adapter.id === 'gemini' || adapter.id === 'groq' ? `${models.length} free-tier models (confirmed by you)` : `${models.length} verified free models`) : 'No eligible free models in live catalog');
      } catch (error) { statuses[adapter.id] = error instanceof ProviderError ? `${error.kind}: ${error.message}` : 'Catalog unavailable'; }
      finally { timed.dispose(); }
    }));
    // Keep registry order, so the default model does not depend on which provider answered first.
    for (const adapter of this.registry.adapters) for (const model of found.get(adapter.id) ?? []) discovered.set(model.id, model);
    this.models = discovered; this.lastStatuses = statuses; this.change.fire(); this.statusChange.fire(); return statuses;
  }
  private async discover(adapter: ProviderAdapter, key: string | undefined, signal: AbortSignal): Promise<Model[]> {
    const cached = this.discovery.get(adapter.id);
    if (cached && cached.key === key && Date.now() - cached.at < discoveryTtlMs) return cached.models;
    const models = await adapter.discover(key, signal);
    // An empty list is not cached, so a newly available model is picked up on the next request.
    if (models.length) this.discovery.set(adapter.id, { at: Date.now(), key, models });
    return models;
  }
  list() { return [...this.models.values()]; }
  skipped(id: string): boolean { const model = this.models.get(id); return !!model && !this.allowed(model); }
  private allowed(model: Model): boolean { return !this.noTraining() || this.registry.get(model.provider).noTraining === true; }
  /** Models that may receive code under the current settings. */
  usable(): Model[] { return this.list().filter(model => this.allowed(model)); }
  notifyChatVisibilityChanged() { this.unserved.clear(); this.change.fire(); }
  getModelInformation(id: string): vscode.LanguageModelChatInformation | undefined {
    const model = this.models.get(id);
    return model && this.allowed(model) ? this.toInformation(model) : undefined;
  }
  provideLanguageModelChatInformation(): vscode.LanguageModelChatInformation[] {
    const models = this.showInCopilot() ? this.usable() : [];
    return models.length ? [this.autoInformation(models), ...models.map(m => this.toInformation(m))] : [];
  }
  private autoInformation(models: Model[]): vscode.LanguageModelChatInformation {
    // Copilot sizes its requests from these limits, so only count models that can run an agent.
    const tools = models.filter(m => m.tools), pool = tools.length ? tools : models;
    return { id: autoModelId, name: 'Free LLM Auto', family: autoModelId, version: '1', maxInputTokens: autoInputLimit(pool), maxOutputTokens: Math.max(...pool.map(m => m.maxOutputTokens)), capabilities: { toolCalling: tools.length > 0 }, detail: 'Picks a free model and switches when one fails', tooltip: 'Uses your Model priority order, then benchmark order. Requests are sent to whichever provider answers.' };
  }
  private toInformation(m: Model): vscode.LanguageModelChatInformation {
    return { id: m.id, name: m.name, family: m.remoteId, version: '1', maxInputTokens: m.maxInputTokens, maxOutputTokens: m.maxOutputTokens, capabilities: { toolCalling: m.tools }, detail: m.detail, tooltip: `${m.detail}. Requests are sent to ${this.registry.get(m.provider).label}.` };
  }
  async provideLanguageModelChatResponse(info: vscode.LanguageModelChatInformation, messages: readonly vscode.LanguageModelChatRequestMessage[], options: vscode.ProvideLanguageModelChatResponseOptions, progress: vscode.Progress<vscode.LanguageModelResponsePart>, token: vscode.CancellationToken, tool?: ToolRequest): Promise<void> {
    if (!tool && !this.showInCopilot() && options.modelOptions?.freeLlmAutocomplete !== true) throw new ProviderError('provider', 'Models are disabled in Copilot Chat. Enable them in Free LLM Providers.');
    const auto = info.id === autoModelId;
    const model = auto ? undefined : this.models.get(info.id);
    if (!auto && !model) throw new ProviderError('provider', 'Model is unavailable. Refresh Models to verify it again.');
    if (model && !this.allowed(model)) throw new ProviderError('provider', 'This provider is skipped because "No training" mode is on. Choose another model or turn the mode off.');
    const tools = (options.tools ?? []).map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema ?? { type: 'object', properties: {} } } }));
    const choice = options.toolMode === vscode.LanguageModelChatToolMode.Required ? 'required' : undefined;
    const input = convertMessages(messages, typeof options.modelOptions?.systemPrompt === 'string' ? options.modelOptions.systemPrompt : undefined);
    // Tool definitions are sent with every request and count against the model's input limit.
    const estimatedInput = approximateTokens(JSON.stringify(input)) + (tools.length ? approximateTokens(JSON.stringify(tools)) : 0);
    const source: RequestSource = tool ? 'tool' : options.modelOptions?.freeLlmAutocomplete === true ? 'autocomplete' : 'chat';
    const toolDefinitions = tools.length ? approximateTokens(JSON.stringify(tools)) : 0;
    const results = input.filter(message => message.role === 'tool');
    const toolResults = results.length ? approximateTokens(JSON.stringify(results)) : 0;
    const breakdown = { toolDefinitions, toolResults, messages: Math.max(0, estimatedInput - toolDefinitions - toolResults) };
    const needsTools = tools.length > 0 || input.some(message => message.role === 'tool' || !!message.tool_calls?.length);
    const allowFallback = auto || options.modelOptions?.freeLlmAutocomplete === true || this.fallbackEnabled();
    const fits = (other: Model) => (!needsTools || other.tools) && other.maxInputTokens >= estimatedInput;
    const others = () => this.usable().filter(other => other.id !== model?.id && (model?.provider !== 'ollama' || other.provider === 'ollama') && fits(other));
    const all = !model ? orderFallbackModels(sortByBenchmarks(others()), this.modelPriority())
      : [model, ...(allowFallback ? orderFallbackModels(others(), this.modelPriority()) : [])];
    // Skip rate-limited models until their cooldown ends. If all are cooling, try the selected or first one.
    const ready = all.filter(candidate => (this.cooling.get(candidate.id) ?? 0) <= Date.now() && (candidate.id === model?.id || (this.unserved.get(candidate.id) ?? 0) <= Date.now()));
    const candidates = !allowFallback || !ready.length ? all.slice(0, 1) : ready;
    let lastError: ProviderError | undefined, rateLimit: ProviderError | undefined;
    let timeouts = 0;
    // Carry a skipped model's cooldown into the error, so the user still learns when to retry.
    const cooledUntil = model ? this.cooling.get(model.id) ?? 0 : 0;
    const skipped = !!model && !candidates.includes(model) && cooledUntil > Date.now();
    if (skipped) rateLimit = new ProviderError('rate_limit', 'Provider quota or rate limit reached.', String(Math.ceil((cooledUntil - Date.now()) / 1000)));
    // What is sent. It grows when another model has to finish a partial answer.
    let request = input, requestTokens = estimatedInput, partial = '';
    for (const candidate of candidates) {
      if (token.isCancellationRequested) throw new ProviderError('cancelled', 'Request cancelled.');
      // A limit hit earlier in this request may cover this model too.
      if (candidates.length > 1 && (this.cooling.get(candidate.id) ?? 0) > Date.now()) continue;
      const selected = candidate.id === model?.id;
      const adapter = this.registry.get(candidate.provider);
      const key = await this.credentials.get(candidate.provider);
      if (adapter.requiresKey && !key) {
        if (selected) throw new ProviderError('auth', 'Configure the provider API key first.');
        continue;
      }
      let emitted = false, calledTool = false, answer = '';
      let reported: { input: number; output: number } | undefined;
      let answered: Model | undefined;
      const count = () => { if (answered) this.recordTokens({ model: answered, source, input: reported?.input ?? requestTokens, output: reported?.output ?? (answer ? approximateTokens(answer) : 0), estimated: !reported, breakdown }); };
      // A problem with the request itself, which the user should see instead of another model's answer.
      let unsuitable: ProviderError | undefined;
      const timed = timedSignal(token, this.timeoutMs());
      try {
        // Check the exact ID against a recent catalog. Catalog failures never authorize a paid model.
        const verified = (await this.discover(adapter, key, timed.signal)).find(item => item.id === candidate.id && item.remoteId === candidate.remoteId);
        if (!verified) throw new ProviderError('provider', 'Model is no longer verified free or available. Refresh Models.');
        if (needsTools && !verified.tools) unsuitable = new ProviderError('protocol', 'This model does not support tools.');
        else if (verified.maxInputTokens < requestTokens) unsuitable = new ProviderError('protocol', 'Request exceeds this model’s input limit.');
        if (unsuitable) {
          if (selected) throw unsuitable;
          continue;
        }
        const requestedLimit = options.modelOptions?.maxOutputTokens;
        const maxOutputTokens = Number.isInteger(requestedLimit) && requestedLimit > 0 ? Math.min(requestedLimit, verified.maxOutputTokens) : undefined;
        // Say which model is answering, once, and not for autocomplete.
        const announce = () => {
          if (selected || emitted || options.modelOptions?.freeLlmAutocomplete === true) return;
          // Auto choosing its first model is not a switch.
          if (auto && !rateLimit && !lastError) return;
          vscode.window.showInformationMessage(`Free LLM: ${rateLimit ? 'rate limit reached' : 'request failed'}; ${partial ? `${verified.name} (${adapter.label}) is continuing the answer.` : `using ${verified.name} (${adapter.label}) for this request.`}`);
        };
        answered = verified;
        await adapter.stream(verified, request, tools, choice, key, timed.signal, part => {
          timed.extend();
          if (part.truncated) tool?.onTruncated?.();
          if (part.usage) reported = part.usage;
          if (part.text) answer += part.text;
          if (part.call) answer += part.call.name + JSON.stringify(part.call.input);
          if (part.text || part.call) { announce(); if (!emitted) tool?.onModel?.(verified.name, adapter.label); }
          if (part.text) { emitted = true; progress.report(new vscode.LanguageModelTextPart(part.text)); }
          if (part.call) { emitted = calledTool = true; progress.report(new vscode.LanguageModelToolCallPart(part.call.id, part.call.name, part.call.input)); }
        }, maxOutputTokens);
        count();
        if (this.cooling.delete(candidate.id)) this.statusChange.fire();
        return;
      } catch (error) {
        // A request that had started answering used tokens, even though it did not finish.
        if (emitted) count();
        if (token.isCancellationRequested) throw new ProviderError('cancelled', 'Request cancelled.');
        if (unsuitable) throw unsuitable;
        const failure = timed.signal.aborted ? new ProviderError('timeout', 'Provider request timed out.') : error instanceof ProviderError ? error : new ProviderError('provider', 'Provider connection failed.');
        if (failure.kind === 'rate_limit') {
          // Kilo's free models share one request allowance.
          const limited = candidate.provider === 'kilo' ? [candidate, ...this.list().filter(other => other.provider === 'kilo')] : [candidate];
          const until = Date.now() + cooldownMs(failure.retryAfter);
          for (const item of limited) this.cooling.set(item.id, until);
          this.statusChange.fire();
        } else if (this.noTraining() && candidate.provider === 'openrouter' && failure.message.includes('HTTP 404')) {
          this.unserved.set(candidate.id, Date.now() + unservedMs);
        } else this.discovery.delete(candidate.provider);
        this.attemptFailure.fire(`${source} attempt failed model=${candidate.id} kind=${failure.kind} output-started=${emitted} message=${failure.message}`);
        // In Chat another model can finish partial text. A tool call that was already reported cannot be taken back.
        const resumable = source === 'chat' && !calledTool;
        // A rejected key on the selected model needs the user's attention.
        if ((emitted && !resumable) || !allowFallback || failure.kind === 'cancelled' || (selected && failure.kind === 'auth')) throw failure;
        if (emitted) {
          partial += answer;
          request = [...input, { role: 'assistant', content: partial }, { role: 'user', content: continuePrompt }];
          requestTokens = approximateTokens(JSON.stringify(request)) + toolDefinitions;
        }
        lastError = failure;
        if (failure.kind === 'rate_limit') rateLimit = failure;
        if (failure.kind === 'timeout' && ++timeouts >= maxTimeouts) break;
      } finally { timed.dispose(); }
    }
    // A rate limit says when to retry, so report it ahead of a later failure.
    const cause = rateLimit ?? lastError;
    if (cause) throw new ProviderError(cause.kind, `No free fallback succeeded. ${cause.message}`, cause.retryAfter);
    throw new ProviderError('provider', 'No compatible verified free model is available.');
  }
  async provideTokenCount(_model: vscode.LanguageModelChatInformation, text: string | vscode.LanguageModelChatRequestMessage): Promise<number> {
    return approximateTokens(typeof text === 'string' ? text : text.content.map(p => p instanceof vscode.LanguageModelTextPart ? p.value : p instanceof vscode.LanguageModelDataPart ? (isText(p.mimeType) ? textOf(p) : '') : JSON.stringify(p)).join(''));
  }
  dispose() { this.change.dispose(); this.statusChange.dispose(); this.tokenUse.dispose(); this.attemptFailure.dispose(); }
}
