import { it, expect, vi } from 'vitest';
vi.mock('vscode', () => ({
  LanguageModelChatMessageRole: { User: 1, Assistant: 2 },
  LanguageModelTextPart: class { constructor(public value: string) {} },
  LanguageModelToolCallPart: class {},
  LanguageModelToolResultPart: class { constructor(public callId: string, public content: unknown[]) {} },
  LanguageModelDataPart: class { constructor(public data: Uint8Array, public mimeType: string) {} }
}));
import * as vscode from 'vscode';
import { ChatSseParser, type StreamPart } from '../src/providers/openAICompatible';
import { convertMessages } from '../src/copilot/languageModelProvider';

const parse = (...chunks: object[]) => {
  const parts: StreamPart[] = [];
  const parser = new ChatSseParser(part => parts.push(part));
  for (const chunk of chunks) parser.push(`data: ${JSON.stringify(chunk)}\n\n`);
  parser.push('data: [DONE]\n\n'); parser.finish();
  return parts.filter(part => part.usage).map(part => part.usage);
};

it('reads reported usage in each shape', () => {
  const usage = { prompt_tokens: 10, completion_tokens: 3 };
  expect(parse({ usage: null }, { choices: [], usage })).toEqual([{ input: 10, output: 3 }]);
  expect(parse({ x_groq: { usage } })).toEqual([{ input: 10, output: 3 }]);
  expect(parse({ choices: [{ delta: { content: 'a' } }] })).toEqual([]);
});

const data = (mimeType: string) => new (vscode as any).LanguageModelDataPart(Buffer.from('x'), mimeType);
const user = (...content: unknown[]) => [{ role: 1, content }] as any;

it('rejects files the model cannot read, but ignores internal markers', () => {
  expect(() => convertMessages(user(data('application/pdf')))).toThrow('only text');
  expect(() => convertMessages(user(data('application/vnd.openxmlformats-officedocument.wordprocessingml.document')))).toThrow('only text');
  expect(convertMessages(user(new (vscode as any).LanguageModelTextPart('hi'), data('cache_control')))).toEqual([{ role: 'user', content: 'hi' }]);
});

it('notes a file returned by a tool instead of failing the chat', () => {
  const result = new (vscode as any).LanguageModelToolResultPart('1', [data('application/pdf')]);
  expect(convertMessages(user(result))[0]!.content).toContain('File not sent (application/pdf)');
});
