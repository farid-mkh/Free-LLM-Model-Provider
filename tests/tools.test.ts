import { it, expect, vi } from 'vitest';
const { commands, repo, replace } = vi.hoisted(() => ({ commands: new Map<string, () => Promise<void>>(), replace: vi.fn(), repo: { rootUri: { toString: () => 'repo' }, inputBox: { value: '' }, diff: async (cached?: boolean) => cached ? 'diff --git a/a.ts b/a.ts\n+x\n' : '' } }));
vi.mock('vscode', () => ({
  EventEmitter: class { event = () => ({ dispose() {} }); fire() {} dispose() {} },
  CancellationTokenSource: class { token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) }; },
  LanguageModelChatMessageRole: { User: 1, Assistant: 2 }, LanguageModelChatToolMode: { Auto: 1, Required: 2 },
  LanguageModelTextPart: class { constructor(public value: string) {} },
  LanguageModelToolCallPart: class {}, LanguageModelToolResultPart: class {}, LanguageModelDataPart: class {},
  ProgressLocation: { Notification: 15 },
  window: { showInformationMessage: vi.fn(), showErrorMessage: vi.fn(), showWarningMessage: vi.fn(), withProgress: (_options: unknown, task: (progress: unknown, token: unknown) => unknown) => task({}, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) }) },
  commands: { registerCommand: (id: string, run: () => Promise<void>) => { commands.set(id, run); return {}; }, executeCommand: vi.fn() },
  extensions: { getExtension: () => ({ activate: async () => ({ getAPI: () => ({ repositories: [repo] }) }) }) },
  workspace: { applyEdit: vi.fn(), openTextDocument: vi.fn(async () => ({})) },
  languages: { getDiagnostics: () => [] },
  EndOfLine: { LF: 1, CRLF: 2 }, ViewColumn: { Beside: -2 },
  Range: class { start; end; constructor(a: any, b: any, c?: number, d?: number) { this.start = c === undefined ? a : { line: a, character: b }; this.end = c === undefined ? b : { line: c, character: d }; } },
  Position: class { constructor(public line: number, public character: number) {} },
  WorkspaceEdit: class { replace = replace; }
}));
import { filterDiff, fitDiff, fencedCode, commitMessage, trimToFit } from '../src/tools/text';
import * as vscode from 'vscode';
import { ask, fitsModel, registerAssistant } from '../src/tools/assistant';
import { timeLeft } from '../src/ui/statusView';
import { FreeLanguageModelProvider } from '../src/copilot/languageModelProvider';
import { ProviderError, type Model } from '../src/types';

const file = (path: string, body = '+x\n') => `diff --git a/${path} b/${path}\n${body}`;
const remote: Model = { id: 'openrouter:a', provider: 'openrouter', remoteId: 'a', name: 'A', maxInputTokens: 1000, maxOutputTokens: 100, tools: true, detail: '' };
const local: Model = { ...remote, id: 'ollama:l', provider: 'ollama', remoteId: 'l', name: 'Local' };

it('keeps secret and lock files out of diffs', () => {
  const diff = ['src/a.ts', '.env', 'app/.env.local', 'keys/server.pem', 'yarn.lock', 'config/credentials.json', 'src/secretsManager.ts'].map(path => file(path)).join('');
  expect(filterDiff(diff).sections.map(s => s.path)).toEqual(['src/a.ts', 'src/secretsManager.ts']);
  expect(filterDiff('diff --git a/.env b/notes.txt\n').sections).toEqual([]);
});

it('trims a diff to whole files and reports what was left out', () => {
  const fits = (value: string) => value.length <= 60;
  expect(fitDiff(file('a.ts') + file('b.ts', '+'.repeat(100)), fits)).toEqual({ text: file('a.ts'), skipped: ['b.ts'] });
  const partial = fitDiff(file('big.ts', '+'.repeat(100)), fits);
  expect(partial.text.length).toBeLessThanOrEqual(60);
  expect(partial.skipped).toEqual(['big.ts (partly sent)']);
  expect(trimToFit('abc', () => false)).toBe('');
});

it('accepts only one complete code block as a fix', () => {
  expect(fencedCode('Here:\n```ts\n  const a = 1;\n```\n')).toBe('  const a = 1;');
  expect(fencedCode('```ts\nconst a = 1;')).toBeUndefined();
  expect(fencedCode('const a = 1;')).toBeUndefined();
  expect(fencedCode('```\na\n```\n```\nb\n```')).toBeUndefined();
  expect(commitMessage('```\nfix: thing\n```')).toBe('fix: thing');
});

it('respects the model input limit and formats cooldowns', () => {
  expect(fitsModel(remote, 'system', 'short')).toBe(true);
  expect(fitsModel(remote, 'system', 'x'.repeat(5000))).toBe(false);
  expect([timeLeft(5_000, 0), timeLeft(125_000, 0)]).toEqual(['5s', '2m 5s']);
});

function setup(localFails = false) {
  const stream = (text: string, fail = false) => vi.fn(async (_m, _msgs, _t, _c, _k, _s, emit) => { if (fail) throw new ProviderError('rate_limit', 'quota', '60'); emit({ text }); });
  const adapters = {
    openrouter: { id: 'openrouter', label: 'OpenRouter', requiresKey: false, discover: async () => [remote], stream: stream('remote') },
    ollama: { id: 'ollama', label: 'Ollama', requiresKey: false, discover: async () => [local], stream: stream('local', localFails) }
  } as any;
  const provider = new FreeLanguageModelProvider({ adapters: Object.values(adapters), get: (id: string) => adapters[id] } as any, { get: async () => undefined } as any, () => 1000, () => true, () => [], () => false);
  (provider as any).models = new Map([[remote.id, remote], [local.id, local]]);
  return { provider, adapters };
}

it('runs tools while models are hidden from Chat and names the model that answered', async () => {
  const { provider } = setup();
  expect(await ask(provider, remote, 'system', 'prompt')).toEqual({ text: 'remote', by: 'A (OpenRouter)' });
});

it('never sends a tool request from a local model to a remote one', async () => {
  const { provider, adapters } = setup(true);
  expect(await ask(provider, local, 'system', 'prompt')).toBeUndefined();
  expect(adapters.openrouter.stream).not.toHaveBeenCalled();
});

it('keeps cooldowns when the panel refreshes, and clears them on a manual refresh', async () => {
  const { provider } = setup(true);
  await ask(provider, local, 'system', 'prompt');
  await provider.refresh(true);
  expect(provider.cooldowns().map(item => item.model.id)).toEqual([local.id]);
  await provider.refresh();
  expect(provider.cooldowns()).toEqual([]);
});

it('filters a conflicted secret file and keeps backticks in commit messages', () => {
  const diff = file('a.ts') + 'diff --cc .env\n++SECRET=1\n' + 'diff --combined keys/x.pem\n++k\n';
  expect(filterDiff(diff)).toEqual({ sections: [{ path: 'a.ts', text: file('a.ts') }], skipped: ['.env', 'keys/x.pem'] });
  expect(commitMessage('Fix rounding in `average`')).toBe('Fix rounding in `average`');
  expect(commitMessage('"Fix rounding"')).toBe('Fix rounding');
  expect(commitMessage('`a` and `b`')).toBe('`a` and `b`');
});

function commandsFor(reply: string, priority: string[] = []) {
  const { provider, adapters } = setup();
  adapters.openrouter.stream.mockImplementation(async (...args: any[]) => args[6]({ text: reply }));
  registerAssistant({ subscriptions: [] } as any, provider, () => priority);
  return { provider, adapters, run: (name: string) => commands.get(`freeLlm.${name}`)!() };
}

it('replaces an existing commit message only after confirmation', async () => {
  const s = commandsFor('New message');
  repo.inputBox.value = 'mine';
  await s.run('generateCommitMessage');
  expect(repo.inputBox.value).toBe('mine');
  vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Replace' as any);
  await s.run('generateCommitMessage');
  expect(repo.inputBox.value).toBe('New message');
});

function editorWith(versionAfterReply: number) {
  let reads = 0;
  const document = { languageId: 'typescript', eol: 1, isClosed: false, uri: {}, lineCount: 1, get version() { return reads++ ? versionAfterReply : 1; }, lineAt: () => ({ text: 'bad' }), getText: () => 'bad' };
  (vscode.window as any).activeTextEditor = { document, selection: { isEmpty: false, start: { line: 0, character: 0 }, end: { line: 0, character: 3 } } };
  (vscode.window as any).showTextDocument = vi.fn();
}

it.each([
  ['a complete block and an unchanged file', '```\ngood\n```', 1, 1],
  ['a changed file', '```\ngood\n```', 2, 0],
  ['a cut-off reply', '```\ngoo', 1, 0]
])('proposes a fix only for %s', async (_name, reply, version, edits) => {
  replace.mockClear();
  editorWith(version);
  await commandsFor(reply).run('fixSelection');
  expect(replace).toHaveBeenCalledTimes(edits);
  if (edits) expect(replace.mock.calls[0]?.[3]).toMatchObject({ needsConfirmation: true });
});

it('does not send code to a remote model when the local first choice is unavailable', async () => {
  const s = commandsFor('x', ['ollama:gone']);
  (s.provider as any).models = new Map([[remote.id, remote]]);
  await s.run('generateCommitMessage');
  expect(s.adapters.openrouter.stream).not.toHaveBeenCalled();
});

it('lists models in registry order whichever provider answers first', async () => {
  const { provider, adapters } = setup();
  adapters.openrouter.discover = async () => { await new Promise(resolve => setTimeout(resolve, 20)); return [remote]; };
  await provider.refresh();
  expect(provider.list().map(model => model.id)).toEqual([remote.id, local.id]);
});

it('sends nothing to providers that may train when the mode is on', async () => {
  const sent: string[] = [];
  const adapters = {
    gemini: { id: 'gemini', label: 'Gemini', requiresKey: false, discover: async () => [{ ...remote, id: 'gemini:g', provider: 'gemini', remoteId: 'g' }], stream: vi.fn(async () => { sent.push('gemini'); }) },
    zai: { id: 'zai', label: 'Z.AI', noTraining: true, requiresKey: false, discover: async () => [{ ...remote, id: 'zai:z', provider: 'zai', remoteId: 'z' }], stream: vi.fn(async () => { sent.push('zai'); throw new ProviderError('provider', 'down'); }) }
  } as any;
  const provider = new FreeLanguageModelProvider({ adapters: Object.values(adapters), get: (id: string) => adapters[id] } as any, { get: async () => undefined } as any, () => 1000, () => true, () => [], () => true, () => true);
  await provider.refresh();
  expect(provider.usable().map(m => m.id)).toEqual(['zai:z']);
  expect(provider.getModelInformation('gemini:g')).toBeUndefined();
  const [gemini, zai] = provider.list() as [Model, Model];
  await ask(provider, zai, 's', 'p');
  await expect(provider.provideLanguageModelChatResponse({ id: gemini.id } as any, [], { toolMode: 1 } as any, { report: vi.fn() }, { isCancellationRequested: false } as any)).rejects.toThrow('No training');
  expect(sent).toEqual(['zai']);
});

it('does not retry an OpenRouter model that has no provider under the deny option', async () => {
  const other = { ...remote, id: 'openrouter:b', remoteId: 'b' };
  const stream = vi.fn(async (model: Model, _m: unknown, _t: unknown, _c: unknown, _k: unknown, _s: unknown, emit: (part: { text: string }) => void) => { if (model.remoteId === 'a') throw new ProviderError('provider', 'Provider returned HTTP 404.'); emit({ text: 'ok' }); });
  const discover = vi.fn(async () => [remote, other]);
  const adapter = { id: 'openrouter', label: 'OpenRouter', noTraining: true, requiresKey: false, discover, stream };
  const provider = new FreeLanguageModelProvider({ adapters: [adapter], get: () => adapter } as any, { get: async () => undefined } as any, () => 1000, () => true, () => [], () => true, () => true);
  await provider.refresh();
  discover.mockClear();
  const run = () => provider.provideLanguageModelChatResponse({ id: other.id } as any, [], { toolMode: 1 } as any, { report: vi.fn() }, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) } as any);
  stream.mockImplementationOnce(async () => { throw new ProviderError('provider', 'down'); });
  await run().catch(() => {});
  stream.mockClear();
  stream.mockImplementationOnce(async () => { throw new ProviderError('provider', 'down'); });
  await expect(run()).rejects.toThrow();
  expect(stream.mock.calls.map(call => call[0].remoteId)).toEqual(['b']);
});

it.each([
  ['the chosen tools model ahead of the priority list', [local.id, remote.id], ['local']],
  ['the priority list when a remote tools model is unavailable', ['zai:gone', remote.id], ['remote']],
  ['nothing remote when a local tools model is unavailable', ['ollama:gone', remote.id], []]
])('uses %s', async (_name, order, expected) => {
  const s = commandsFor('message', order);
  const used: string[] = [];
  s.adapters.openrouter.stream.mockImplementation(async (...args: any[]) => { used.push('remote'); args[6]({ text: 'x' }); });
  s.adapters.ollama.stream.mockImplementation(async (...args: any[]) => { used.push('local'); args[6]({ text: 'x' }); });
  repo.inputBox.value = '';
  await s.run('generateCommitMessage');
  expect(used).toEqual(expected);
});

it('counts tokens for the model that answered, apart by kind of request', async () => {
  const { provider } = setup(true);
  const used: string[] = [];
  provider.onDidUseTokens(record => used.push(record.source));
  const request = (modelOptions: object) => provider.provideLanguageModelChatResponse({ id: local.id } as any, [], { toolMode: 1, modelOptions } as any, { report: vi.fn() }, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) } as any);
  await ask(provider, remote, 'system', 'prompt');
  await expect(request({})).rejects.toThrow();
  expect(provider.tokenTotals().map(total => [total.model.id, total.requests, total.bySource.tool, total.estimated])).toEqual([['openrouter:a', 1, 1, true]]);
});

it('uses the counts a provider reports', async () => {
  const { provider, adapters } = setup();
  adapters.openrouter.stream = vi.fn(async (...args: any[]) => { args[6]({ text: 'hi' }); args[6]({ usage: { input: 120, output: 7 } }); });
  await ask(provider, remote, 'system', 'prompt');
  expect(provider.tokenTotals().map(total => [total.input, total.output, total.estimated])).toEqual([[120, 7, false]]);
});
