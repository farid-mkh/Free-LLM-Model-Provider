import * as vscode from 'vscode';
import type { FreeLanguageModelProvider } from '../copilot/languageModelProvider';
import type { AutocompletePreferences } from '../services/autocompletePreferences';
import { ProviderError } from '../types';
import { cleanCompletion, wantsBlock } from './completionText';
export { cleanCompletion };

const rules = 'Return only the exact text to insert. Do not repeat code that is already before or after the cursor. Do not use Markdown fences or explanations. Follow the style of the surrounding code.';
const blockPrompt = `Complete the code at the cursor with the next complete logical block, such as a whole function body, loop, or the next few statements. Work out the intent from names, comments, and nearby code. Stop where that block ends, within 25 lines. If the block must start on a new line, begin with a newline. ${rules}`;
const linePrompt = `Complete the current line at the cursor. ${rules}`;
export type SuggestionActivity = 'waiting' | 'blocked' | 'requesting' | 'suggested' | 'failed' | 'idle' | 'empty';
export interface SuggestionDiagnostic { requestId: number; modelId: string; modelName: string; result: 'started' | 'suggested' | 'empty' | 'failed' | 'discarded'; durationMs: number; detail?: string }

export function completionPrompt(document: Pick<vscode.TextDocument, 'lineAt' | 'lineCount' | 'languageId'>, position: vscode.Position, maxChars = 14_000): { prompt: string; linePrefix: string; lineRest: string; following: string[]; preceding: string[] } {
  const start = Math.max(0, position.line - 150);
  const end = Math.min(document.lineCount - 1, position.line + 40);
  const current = document.lineAt(position.line).text;
  const linePrefix = current.slice(0, position.character), lineRest = current.slice(position.character);
  const before: string[] = [], following: string[] = [];
  for (let line = start; line < position.line; line++) before.push(document.lineAt(line).text);
  for (let line = position.line + 1; line <= end; line++) following.push(document.lineAt(line).text);
  before.push(linePrefix);
  const joined = before.join('\n');
  const prefix = joined.slice(-Math.min(10_000, Math.floor(maxChars * 0.7)));
  const suffix = [lineRest, ...following].join('\n').slice(0, Math.min(2000, Math.floor(maxChars * 0.2)));
  // Imports and declarations at the top of the file, when the text above no longer reaches them.
  const top: string[] = [];
  if (start > 0 || prefix.length < joined.length) for (let line = 0; line < Math.min(30, start || position.line); line++) top.push(document.lineAt(line).text);
  const header = top.join('\n').slice(0, Math.min(1000, Math.floor(maxChars * 0.1)));
  return { prompt: `Language: ${document.languageId}\n${header ? `<top_of_file>\n${header}\n</top_of_file>\n` : ''}<code>\n${prefix}<CURSOR>${suffix}\n</code>\nReply with only the text to insert in place of <CURSOR>.`, linePrefix, lineRest, following, preceding: before.slice(0, -1) };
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
interface Suggestion { uri: string; modelId: string; line: number; character: number; above: string; linePrefix: string; after: string; text: string; at: number }

// The code around a suggestion. It is only reused while these stay the same.
function linesAbove(document: vscode.TextDocument, line: number): string {
  const above: string[] = [];
  for (let index = Math.max(0, line - 80); index < line; index++) above.push(document.lineAt(index).text);
  return above.join('\n');
}
function textAfter(document: vscode.TextDocument, position: vscode.Position): string {
  const after = [document.lineAt(position.line).text.slice(position.character)];
  for (let line = position.line + 1; line <= Math.min(document.lineCount - 1, position.line + 40); line++) after.push(document.lineAt(line).text);
  return after.join('\n');
}
/** What the user has typed from where a suggestion started to the cursor, across lines. */
function typedSince(document: vscode.TextDocument, last: Suggestion, position: vscode.Position): string | undefined {
  if (position.line < last.line || (position.line === last.line && position.character < last.character)) return undefined;
  if (document.lineAt(last.line).text.slice(0, last.character) !== last.linePrefix) return undefined;
  const lines: string[] = [];
  for (let line = last.line; line <= position.line; line++) {
    const text = document.lineAt(line).text;
    lines.push(text.slice(line === last.line ? last.character : 0, line === position.line ? position.character : text.length));
  }
  return lines.join('\n');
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
    const typed = typedSince(document, last, position);
    // Asking again at the same spot by hand should produce a new suggestion.
    if (typed === undefined || (!typed && context.triggerKind === vscode.InlineCompletionTriggerKind.Invoke)) return undefined;
    if (!last.text.startsWith(typed) || last.text.length === typed.length) return undefined;
    if (linesAbove(document, last.line) !== last.above || textAfter(document, position) !== last.after) return undefined;
    return completionItem(document, position, context, last.text.slice(typed.length));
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
    // Small local models have little room, so the context is sized to the model.
    const { prompt, linePrefix, lineRest, following, preceding } = completionPrompt(document, position, model.maxInputTokens ? Math.max(1500, (model.maxInputTokens - 500) * 3) : undefined);
    const block = wantsBlock(lineRest);
    let truncated = false;
    this.activeRequests++;
    const requestId = ++this.nextRequestId, startedAt = Date.now();
    this.onDiagnostic({ requestId, modelId: model.id, modelName: model.name, result: 'started', durationMs: 0 });
    this.onActivity('requesting', model.name);
    let output = '';
    try {
      await this.models.provideLanguageModelChatResponse(model,
        [{ role: vscode.LanguageModelChatMessageRole.User, name: undefined, content: [new vscode.LanguageModelTextPart(prompt)] }],
        { toolMode: vscode.LanguageModelChatToolMode.Auto, modelOptions: { systemPrompt: block ? blockPrompt : linePrompt, maxOutputTokens: block ? 512 : 128, freeLlmAutocomplete: true } },
        { report: part => { if (part instanceof vscode.LanguageModelTextPart) output += part.value; } }, token, { onTruncated: () => { truncated = true; } });
      if (token.isCancellationRequested || document.version !== version) { this.finish('idle', model, requestId, startedAt); return []; }
      const text = cleanCompletion(output, linePrefix, { lineRest, following, preceding, block, truncated, languageId: document.languageId });
      const item = completionItem(document, position, context, text);
      const items = item ? [item] : [];
      if (item) this.last = { uri: document.uri.toString(), modelId: model.id, line: position.line, character: position.character, above: linesAbove(document, position.line), after: textAfter(document, position), linePrefix, text, at: Date.now() };
      const detail = item ? undefined : text && context.selectedCompletionInfo ? 'The completion menu selection did not match this suggestion. Dismiss the menu and try again.' : 'The model returned no usable completion.';
      this.finish(item ? 'suggested' : 'empty', model, requestId, startedAt, detail);
      return items;
    } catch (error) {
      this.finish(token.isCancellationRequested ? 'idle' : 'failed', model, requestId, startedAt, error instanceof ProviderError ? `${error.kind}: ${error.message}` : 'The provider request failed.');
      return [];
    }
  }
}
