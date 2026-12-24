import * as vscode from 'vscode';
import type { FreeLanguageModelProvider } from '../copilot/languageModelProvider';
import type { AutocompletePreferences } from '../services/autocompletePreferences';

const systemPrompt = 'Complete the code at the cursor. Return only the exact text to insert. Do not repeat existing prefix or suffix. Do not use Markdown fences or explanations. Keep the completion concise and respect the surrounding language and style.';
export type SuggestionActivity = 'requesting' | 'suggested' | 'failed' | 'idle';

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

function waitForPause(ms: number, token: vscode.CancellationToken): Promise<boolean> {
  if (token.isCancellationRequested) return Promise.resolve(false);
  return new Promise(resolve => {
    const timer = setTimeout(() => { subscription.dispose(); resolve(!token.isCancellationRequested); }, ms);
    const subscription = token.onCancellationRequested(() => { clearTimeout(timer); subscription.dispose(); resolve(false); });
  });
}

export class FreeInlineCompletionProvider implements vscode.InlineCompletionItemProvider {
  private lastRequestAt = 0;
  private activeRequests = 0;
  constructor(private readonly models: FreeLanguageModelProvider, private readonly preferences: AutocompletePreferences, private readonly onActivity: (activity: SuggestionActivity, modelName: string) => void = () => {}) {}

  private finish(activity: SuggestionActivity, modelName: string) {
    this.activeRequests--;
    if (this.activeRequests === 0) this.onActivity(activity, modelName);
  }

  async provideInlineCompletionItems(document: vscode.TextDocument, position: vscode.Position, context: vscode.InlineCompletionContext, token: vscode.CancellationToken): Promise<vscode.InlineCompletionItem[]> {
    const config = vscode.workspace.getConfiguration('freeLlm');
    if (!this.preferences.enabled() || token.isCancellationRequested) return [];
    const id = this.preferences.model();
    const model = this.models.getModelInformation(id);
    if (!model || document.uri.scheme !== 'file' || document.isClosed) return [];
    if (context.triggerKind === vscode.InlineCompletionTriggerKind.Automatic) {
      if (Date.now() - this.lastRequestAt < 1000) return [];
      if (!await waitForPause(config.get<number>('autocompleteDebounceMs', 350), token)) return [];
    }
    const version = document.version;
    const { prompt, linePrefix } = completionPrompt(document, position);
    if (!linePrefix.trim() && context.triggerKind === vscode.InlineCompletionTriggerKind.Automatic) return [];
    this.lastRequestAt = Date.now();
    this.activeRequests++;
    this.onActivity('requesting', model.name);
    let output = '';
    try {
      await this.models.provideLanguageModelChatResponse(model,
        [{ role: vscode.LanguageModelChatMessageRole.User, name: undefined, content: [new vscode.LanguageModelTextPart(prompt)] }],
        { toolMode: vscode.LanguageModelChatToolMode.Auto, modelOptions: { systemPrompt, maxOutputTokens: 160, freeLlmAutocomplete: true } },
        { report: part => { if (part instanceof vscode.LanguageModelTextPart) output += part.value; } }, token);
      if (token.isCancellationRequested || document.version !== version) { this.finish('idle', model.name); return []; }
      const text = cleanCompletion(output, linePrefix);
      const items = text ? [new vscode.InlineCompletionItem(text, new vscode.Range(position, position))] : [];
      this.finish(text ? 'suggested' : 'idle', model.name);
      return items;
    } catch {
      this.finish(token.isCancellationRequested ? 'idle' : 'failed', model.name);
      return [];
    }
  }
}
