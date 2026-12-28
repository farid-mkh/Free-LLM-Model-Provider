import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => ({
  InlineCompletionTriggerKind: { Invoke: 0, Automatic: 1 },
  LanguageModelChatMessageRole: { User: 1 }, LanguageModelChatToolMode: { Auto: 1 },
  LanguageModelTextPart: class { constructor(public value: string) {} },
  InlineCompletionItem: class { constructor(public insertText: string) {} },
  Range: class {
    constructor(public start: any, public end: any) {}
    contains(position: any) { return this.start.line === position.line && this.end.line === position.line && this.start.character <= position.character && position.character <= this.end.character; }
  },
  workspace: { getConfiguration: vi.fn() }
}));
import * as vscode from 'vscode';
import { completionPrompt, cleanCompletion, completionItem, FreeInlineCompletionProvider } from '../src/autocomplete/inlineCompletionProvider';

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
    const diagnostics: string[] = [];
    const model = { getModelInformation: () => ({ id: 'local', name: 'Local model' }), provideLanguageModelChatResponse: async (_info: unknown, _messages: unknown, _options: unknown, progress: any) => progress.report(new vscode.LanguageModelTextPart('world')) } as any;
    const document = { uri: { scheme: 'file' }, isClosed: false, version: 1, lineCount: 1, languageId: 'typescript', lineAt: () => ({ text: 'hello ' }) } as any;
    const result = await new FreeInlineCompletionProvider(model, { enabled: () => true, model: () => 'local' } as any, state => activity.push(state), event => diagnostics.push(`${event.result}:${event.modelId}`)).provideInlineCompletionItems(document, { line: 0, character: 6 } as any, { triggerKind: vscode.InlineCompletionTriggerKind.Invoke } as any, { isCancellationRequested: false } as any);
    expect(activity).toEqual(['requesting', 'suggested']);
    expect(diagnostics).toEqual(['started:local', 'suggested:local']);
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
  it('requests automatically on a blank line', async () => {
    vi.mocked(vscode.workspace.getConfiguration).mockReturnValue({ get: () => 0 } as any);
    const activity: string[] = [];
    const model = { getModelInformation: () => ({ id: 'local', name: 'Local model' }), provideLanguageModelChatResponse: vi.fn(async (_info: unknown, _messages: unknown, _options: unknown, progress: any) => progress.report(new vscode.LanguageModelTextPart('const next = true;'))) } as any;
    const document = { uri: { scheme: 'file' }, isClosed: false, version: 1, lineCount: 1, languageId: 'typescript', lineAt: () => ({ text: '' }) } as any;
    const result = await new FreeInlineCompletionProvider(model, { enabled: () => true, model: () => 'local' } as any, state => activity.push(state)).provideInlineCompletionItems(document, { line: 0, character: 0 } as any, { triggerKind: vscode.InlineCompletionTriggerKind.Automatic } as any, { isCancellationRequested: false } as any);
    expect(model.provideLanguageModelChatResponse).toHaveBeenCalledOnce();
    expect(activity).toEqual(['requesting', 'suggested']);
    expect(result[0]?.insertText).toBe('const next = true;');
  });
  it('matches the selected completion widget range before showing ghost text', async () => {
    const start = { line: 0, character: 7 }, end = { line: 0, character: 8 };
    const document = { getText: (range: any) => range.start.character === 7 && range.end.character === 8 ? '.' : '' } as any;
    const context = { selectedCompletionInfo: { range: new vscode.Range(start as any, end as any), text: '.log' } } as any;
    expect(completionItem(document, end as any, context, 'log(value)')?.insertText).toBe('.log(value)');
    expect(completionItem(document, end as any, context, 'toString()')).toBeUndefined();
  });
});

it('reuses the rest of a suggestion while the user types it', async () => {
  vi.mocked(vscode.workspace.getConfiguration).mockReturnValue({ get: () => 0 } as any);
  let line = 'const ';
  const respond = vi.fn(async (_info: unknown, _messages: unknown, _options: unknown, progress: any) => progress.report(new vscode.LanguageModelTextPart('total = 0;')));
  const model = { getModelInformation: () => ({ id: 'local', name: 'Local model' }), provideLanguageModelChatResponse: respond } as any;
  const document = { uri: { scheme: 'file' }, isClosed: false, version: 1, lineCount: 1, languageId: 'typescript', lineAt: () => ({ text: line }) } as any;
  const inline = new FreeInlineCompletionProvider(model, { enabled: () => true, model: () => 'local' } as any);
  const run = async (kind = vscode.InlineCompletionTriggerKind.Automatic) => (await inline.provideInlineCompletionItems(document, { line: 0, character: line.length } as any, { triggerKind: kind } as any, { isCancellationRequested: false } as any))[0]?.insertText;
  expect(await run()).toBe('total = 0;');
  line = 'const tot';
  expect(await run()).toBe('al = 0;');
  expect(await run(vscode.InlineCompletionTriggerKind.Invoke)).toBe('al = 0;');
  expect(respond).toHaveBeenCalledTimes(1);
  line = 'const x';
  await run();
  expect(respond).toHaveBeenCalledTimes(2);
  await run(vscode.InlineCompletionTriggerKind.Invoke);
  expect(respond).toHaveBeenCalledTimes(3);
});

it('keeps showing a block while the user types into its next line', async () => {
  vi.mocked(vscode.workspace.getConfiguration).mockReturnValue({ get: () => 0 } as any);
  let lines = ['function f() {'];
  const respond = vi.fn(async (_info: unknown, _messages: unknown, _options: unknown, progress: any) => progress.report(new vscode.LanguageModelTextPart('\n  const a = 1;\n  return a;')));
  const model = { getModelInformation: () => ({ id: 'local', name: 'Local' }), provideLanguageModelChatResponse: respond } as any;
  const document = { uri: { scheme: 'file' }, isClosed: false, version: 1, languageId: 'typescript', get lineCount() { return lines.length; }, lineAt: (i: number) => ({ text: lines[i] }) } as any;
  const inline = new FreeInlineCompletionProvider(model, { enabled: () => true, model: () => 'local' } as any);
  const run = async () => (await inline.provideInlineCompletionItems(document, { line: lines.length - 1, character: lines.at(-1)!.length } as any, { triggerKind: vscode.InlineCompletionTriggerKind.Automatic } as any, { isCancellationRequested: false } as any))[0]?.insertText;
  await run();
  lines = ['function f() {', '  const'];
  expect(await run()).toBe(' a = 1;\n  return a;');
  expect(respond).toHaveBeenCalledTimes(1);
});

it('sizes the context to a small model and keeps the top of the file', () => {
  const lines = Array.from({ length: 400 }, (_, i) => i ? `const value${i} = '${'x'.repeat(60)}';` : "import a from 'a';");
  const document = { lineCount: lines.length, languageId: 'typescript', lineAt: (i: number) => ({ text: lines[i] }) } as any;
  const { prompt } = completionPrompt(document, { line: 300, character: 0 } as any, (3072 - 500) * 3);
  expect(prompt).toContain("import a from 'a';");
  expect(prompt.length).toBeLessThan(3072 * 3);
});
