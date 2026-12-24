import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => ({
  InlineCompletionTriggerKind: { Invoke: 0, Automatic: 1 },
  LanguageModelChatMessageRole: { User: 1 }, LanguageModelChatToolMode: { Auto: 1 },
  LanguageModelTextPart: class { constructor(public value: string) {} },
  InlineCompletionItem: class { constructor(public insertText: string) {} },
  Range: class { constructor() {} },
  workspace: { getConfiguration: vi.fn() }
}));
import * as vscode from 'vscode';
import { completionPrompt, cleanCompletion, FreeInlineCompletionProvider } from '../src/autocomplete/inlineCompletionProvider';

describe('inline autocomplete', () => {
  it('builds bounded before and after context around the cursor', () => {
    const lines = ['const value = 1;', 'console.lo', 'return value;'];
    const doc = { lineCount: lines.length, languageId: 'typescript', lineAt: (i: number) => ({ text: lines[i] }) } as any;
    const result = completionPrompt(doc, { line: 1, character: 10 } as any);
    expect(result.prompt).toContain('Language: typescript');
    expect(result.prompt).toContain('console.lo');
    expect(result.prompt).toContain('return value;');
    expect(result.linePrefix).toBe('console.lo');
  });
  it('removes fences and repeated line prefix', () => {
    expect(cleanCompletion('```ts\nconsole.log(value);\n```', 'console.')).toBe('log(value);');
    expect(cleanCompletion('Here is code', '')).toBe('');
  });
  it('does not request suggestions until enabled with a verified model', async () => {
    vi.mocked(vscode.workspace.getConfiguration).mockReturnValue({ get: (name: string) => name === 'autocompleteEnabled' ? false : '' } as any);
    const model = { provideLanguageModelChatInformation: vi.fn(), provideLanguageModelChatResponse: vi.fn() } as any;
    const result = await new FreeInlineCompletionProvider(model, { enabled: () => false, model: () => '' } as any).provideInlineCompletionItems({} as any, {} as any, {} as any, { isCancellationRequested: false } as any);
    expect(result).toEqual([]);
    expect(model.provideLanguageModelChatResponse).not.toHaveBeenCalled();
  });
  it('reports an active request and a ready suggestion', async () => {
    vi.mocked(vscode.workspace.getConfiguration).mockReturnValue({ get: () => 350 } as any);
    const activity: string[] = [];
    const model = { getModelInformation: () => ({ id: 'local', name: 'Local model' }), provideLanguageModelChatResponse: async (_info: unknown, _messages: unknown, _options: unknown, progress: any) => progress.report(new vscode.LanguageModelTextPart('world')) } as any;
    const document = { uri: { scheme: 'file' }, isClosed: false, version: 1, lineCount: 1, languageId: 'typescript', lineAt: () => ({ text: 'hello ' }) } as any;
    const result = await new FreeInlineCompletionProvider(model, { enabled: () => true, model: () => 'local' } as any, state => activity.push(state)).provideInlineCompletionItems(document, { line: 0, character: 6 } as any, { triggerKind: vscode.InlineCompletionTriggerKind.Invoke } as any, { isCancellationRequested: false } as any);
    expect(activity).toEqual(['requesting', 'suggested']);
    expect(result[0]?.insertText).toBe('world');
  });
  it('reports a request failure and does not show a suggestion', async () => {
    const activity: string[] = [];
    const model = { getModelInformation: () => ({ id: 'local', name: 'Local model' }), provideLanguageModelChatResponse: async () => { throw new Error('unavailable'); } } as any;
    const document = { uri: { scheme: 'file' }, isClosed: false, version: 1, lineCount: 1, languageId: 'typescript', lineAt: () => ({ text: 'hello ' }) } as any;
    const result = await new FreeInlineCompletionProvider(model, { enabled: () => true, model: () => 'local' } as any, state => activity.push(state)).provideInlineCompletionItems(document, { line: 0, character: 6 } as any, { triggerKind: vscode.InlineCompletionTriggerKind.Invoke } as any, { isCancellationRequested: false } as any);
    expect(activity).toEqual(['requesting', 'failed']);
    expect(result).toEqual([]);
  });
});
