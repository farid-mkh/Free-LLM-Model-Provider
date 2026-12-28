import * as vscode from 'vscode';
import type { FreeLanguageModelProvider } from '../copilot/languageModelProvider';
import type { AutocompletePreferences } from '../services/autocompletePreferences';
import { ProviderError } from '../types';

const systemPrompt = 'Complete the code at the cursor. Return only the exact text to insert. Do not repeat existing prefix or suffix. Do not use Markdown fences or explanations. Keep the completion concise and respect the surrounding language and style.';
export type SuggestionActivity = 'waiting' | 'blocked' | 'requesting' | 'suggested' | 'failed' | 'idle' | 'empty';
export interface SuggestionDiagnostic { requestId: number; modelId: string; modelName: string; result: 'started' | 'suggested' | 'empty' | 'failed' | 'discarded'; durationMs: number; detail?: string }

export function completionPrompt(document: Pick<vscode.TextDocument, 'lineAt' | 'lineCount' | 'languageId'>, position: vscode.Position): { prompt: string; linePrefix: string } {
  const start = Math.max(0, position.line - 80);
  const end = Math.min(document.lineCount - 1, position.line + 40);
  const before: string[] = [], after: string[] = [];
  for (let line = start; line <= end; line++) {
    const text = document.lineAt(line).text;
    if (line < position.line) before.push(text);
    else if (line === position.line) { before.push(text.slice(0, position.character)); after.push(text.slice(position.character)); }
    else after.push(text);
  }
  const prefix = before.join('\n').slice(-6000);
  const suffix = after.join('\n').slice(0, 2000);
  return { prompt: `Language: ${document.languageId}\n<before>\n${prefix}\n</before>\n<after>\n${suffix}\n</after>\nComplete at the boundary between before and after.`, linePrefix: document.lineAt(position.line).text.slice(0, position.character) };
}

export function cleanCompletion(raw: string, linePrefix: string): string {
  let value = raw.slice(0, 1600).replace(/^```[^\n]*\n/, '').replace(/\n```\s*$/, '');
  if (linePrefix && value.startsWith(linePrefix)) value = value.slice(linePrefix.length);
  // Preserve meaningful indentation, but avoid empty or explanatory output.
  if (!value.trim() || /^\s*(?:Here is|Sure[,!]|Explanation:)/i.test(value)) return '';
  return value;
}

export function completionItem(document: vscode.TextDocument, position: vscode.Position, context: vscode.InlineCompletionContext, text: string): vscode.InlineCompletionItem | undefined {
  if (!text) return undefined;
  const selected = context.selectedCompletionInfo;
  if (!selected) return new vscode.InlineCompletionItem(text, new vscode.Range(position, position));
  if (!selected.range.contains(position)) return undefined;
  const before = document.getText(new vscode.Range(selected.range.start, position));
  const after = document.getText(new vscode.Range(position, selected.range.end));
  const replacement = before + text + after;
  if (!replacement.startsWith(selected.text)) return undefined;
  return new vscode.InlineCompletionItem(replacement, selected.range);
}

function waitForPause(ms: number, token: vscode.CancellationToken): Promise<boolean> {
  if (token.isCancellationRequested) return Promise.resolve(false);
  return new Promise(resolve => {
    const timer = setTimeout(() => { subscription.dispose(); resolve(!token.isCancellationRequested); }, ms);
    const subscription = token.onCancellationRequested(() => { clearTimeout(timer); subscription.dispose(); resolve(false); });
  });
}

const reuseMs = 2 * 60_000;
interface Suggestion { uri: string; modelId: string; above: string; linePrefix: string; after: string; text: string; at: number }

// The unchanged surroundings of the cursor. A suggestion is only reused while these stay the same.
function surroundings(document: vscode.TextDocument, position: vscode.Position): { above: string; after: string } {
  const above: string[] = [], after = [document.lineAt(position.line).text.slice(position.character)];
  for (let line = Math.max(0, position.line - 80); line < position.line; line++) above.push(document.lineAt(line).text);
  for (let line = position.line + 1; line <= Math.min(document.lineCount - 1, position.line + 40); line++) after.push(document.lineAt(line).text);
  return { above: above.join('\n'), after: after.join('\n') };
}

export class FreeInlineCompletionProvider implements vscode.InlineCompletionItemProvider {
  private activeRequests = 0;
  private nextRequestId = 0;
  private last: Suggestion | undefined;
  constructor(private readonly models: FreeLanguageModelProvider, private readonly preferences: AutocompletePreferences, private readonly onActivity: (activity: SuggestionActivity, modelName: string, detail?: string) => void = () => {}, private readonly onDiagnostic: (event: SuggestionDiagnostic) => void = () => {}) {}

  private finish(activity: 'suggested' | 'empty' | 'failed' | 'idle', model: vscode.LanguageModelChatInformation, requestId: number, startedAt: number, detail?: string) {
    this.activeRequests--;
    this.onDiagnostic({ requestId, modelId: model.id, modelName: model.name, result: activity === 'idle' ? 'discarded' : activity, durationMs: Date.now() - startedAt, detail });
    if (this.activeRequests === 0) this.onActivity(activity, model.name, detail);
  }

  /** What is left of the last suggestion after the user typed part of it. */
  private reuse(document: vscode.TextDocument, position: vscode.Position, context: vscode.InlineCompletionContext, modelId: string): vscode.InlineCompletionItem | undefined {
    const last = this.last;
    if (!last || last.modelId !== modelId || last.uri !== document.uri.toString() || Date.now() - last.at > reuseMs) return undefined;
    const linePrefix = document.lineAt(position.line).text.slice(0, position.character);
    if (!linePrefix.startsWith(last.linePrefix)) return undefined;
    const typed = linePrefix.slice(last.linePrefix.length);
    // Asking again at the same spot by hand should produce a new suggestion.
    if (!typed && context.triggerKind === vscode.InlineCompletionTriggerKind.Invoke) return undefined;
    if (!last.text.startsWith(typed) || last.text.length === typed.length) return undefined;
    const now = surroundings(document, position);
    return now.above === last.above && now.after === last.after ? completionItem(document, position, context, last.text.slice(typed.length)) : undefined;
  }

  async provideInlineCompletionItems(document: vscode.TextDocument, position: vscode.Position, context: vscode.InlineCompletionContext, token: vscode.CancellationToken): Promise<vscode.InlineCompletionItem[]> {
    const config = vscode.workspace.getConfiguration('freeLlm');
    if (!this.preferences.enabled() || token.isCancellationRequested) return [];
    const id = this.preferences.model();
    const model = this.models.getModelInformation(id);
    if (!model || !['file', 'untitled'].includes(document.uri.scheme) || document.isClosed) return [];
    const reused = this.reuse(document, position, context, model.id);
    if (reused) {
      this.onDiagnostic({ requestId: ++this.nextRequestId, modelId: model.id, modelName: model.name, result: 'suggested', durationMs: 0, detail: 'reused, no request sent' });
      if (this.activeRequests === 0) this.onActivity('suggested', model.name);
      return [reused];
    }
    if (context.triggerKind === vscode.InlineCompletionTriggerKind.Automatic) {
      const extraDelay = config.get<number>('autocompleteDebounceMs', 300);
      if (extraDelay > 0 && !await waitForPause(extraDelay, token)) return [];
    }
    const version = document.version;
    const { prompt, linePrefix } = completionPrompt(document, position);
    this.activeRequests++;
    const requestId = ++this.nextRequestId, startedAt = Date.now();
    this.onDiagnostic({ requestId, modelId: model.id, modelName: model.name, result: 'started', durationMs: 0 });
    this.onActivity('requesting', model.name);
    let output = '';
    try {
      await this.models.provideLanguageModelChatResponse(model,
        [{ role: vscode.LanguageModelChatMessageRole.User, name: undefined, content: [new vscode.LanguageModelTextPart(prompt)] }],
        { toolMode: vscode.LanguageModelChatToolMode.Auto, modelOptions: { systemPrompt, maxOutputTokens: 160, freeLlmAutocomplete: true } },
        { report: part => { if (part instanceof vscode.LanguageModelTextPart) output += part.value; } }, token);
      if (token.isCancellationRequested || document.version !== version) { this.finish('idle', model, requestId, startedAt); return []; }
      const text = cleanCompletion(output, linePrefix);
      const item = completionItem(document, position, context, text);
      const items = item ? [item] : [];
      if (item) this.last = { uri: document.uri.toString(), modelId: model.id, ...surroundings(document, position), linePrefix, text, at: Date.now() };
      const detail = item ? undefined : text && context.selectedCompletionInfo ? 'The completion menu selection did not match this suggestion. Dismiss the menu and try again.' : 'The model returned no usable completion.';
      this.finish(item ? 'suggested' : 'empty', model, requestId, startedAt, detail);
      return items;
    } catch (error) {
      this.finish(token.isCancellationRequested ? 'idle' : 'failed', model, requestId, startedAt, error instanceof ProviderError ? `${error.kind}: ${error.message}` : 'The provider request failed.');
      return [];
    }
  }
}
