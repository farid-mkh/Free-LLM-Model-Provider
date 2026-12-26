import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => ({ LanguageModelChatMessageRole: { User: 1, Assistant: 2 }, LanguageModelTextPart: class { constructor(public value: string) {} }, LanguageModelToolCallPart: class { constructor(public callId: string, public name: string, public input: object) {} }, LanguageModelToolResultPart: class { constructor(public callId: string, public content: object[]) {} }, LanguageModelDataPart: class { constructor(public data: Uint8Array, public mimeType: string) {} } }));
import * as vscode from 'vscode';
import { convertMessages, approximateTokens } from '../src/copilot/languageModelProvider';
describe('VS Code conversion', () => {
  it('preserves system, user, assistant tool calls, and tool results', () => {
    const messages = [
      { role: 1, name: undefined, content: [new vscode.LanguageModelTextPart('Hello')] },
      { role: 2, name: undefined, content: [new vscode.LanguageModelToolCallPart('c1', 'read', { path: '/x' })] },
      { role: 1, name: undefined, content: [new vscode.LanguageModelToolResultPart('c1', [new vscode.LanguageModelTextPart('data')])] }
    ] as vscode.LanguageModelChatRequestMessage[];
    expect(convertMessages(messages, 'Instructions')).toEqual([
      { role: 'system', content: 'Instructions' }, { role: 'user', content: 'Hello' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{"path":"/x"}' } }] },
      { role: 'tool', tool_call_id: 'c1', content: 'data' }
    ]);
  });
  it('puts tool results ahead of user text from the same message', () => {
    const messages = [
      { role: 2, name: undefined, content: [new vscode.LanguageModelToolCallPart('c1', 'read', {})] },
      { role: 1, name: undefined, content: [new vscode.LanguageModelTextPart('next'), new vscode.LanguageModelToolResultPart('c1', [new vscode.LanguageModelTextPart('data')])] }
    ] as vscode.LanguageModelChatRequestMessage[];
    expect(convertMessages(messages).map(m => [m.role, m.content])).toEqual([['assistant', null], ['tool', 'data'], ['user', 'next']]);
  });
  it('ignores cache markers, reads text data, and rejects images clearly', () => {
    const data = (value: string, mime: string) => new vscode.LanguageModelDataPart(Buffer.from(value), mime);
    const user = (...content: unknown[]) => [{ role: 1, name: undefined, content }] as vscode.LanguageModelChatRequestMessage[];
    expect(convertMessages(user(new vscode.LanguageModelTextPart('a'), data('ephemeral', 'cache_control'), data('{"b":1}', 'application/json')))).toEqual([{ role: 'user', content: 'a{"b":1}' }]);
    expect(convertMessages(user(data('ephemeral', 'cache_control')))).toEqual([]);
    expect(() => convertMessages(user(data('png', 'image/png')))).toThrow('Images are not supported');
  });
  it('counts UTF-8 bytes approximately', () => expect(approximateTokens('hello')).toBe(3));
});
