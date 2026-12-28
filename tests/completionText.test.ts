import { describe, it, expect } from 'vitest';
import { cleanCompletion, wantsBlock } from '../src/autocomplete/completionText';

describe('block completion cleanup', () => {
  it('chooses block or line from what follows the cursor', () => {
    expect(['', '}', ');', '  '].map(wantsBlock)).toEqual([true, true, true, true]);
    expect([' + 1', 'name)'].map(wantsBlock)).toEqual([false, false]);
  });
  it('fills an empty pair of braces without doubling the closing one', () => {
    expect(cleanCompletion('return a + b;\n}', 'function add(a, b) {', { lineRest: '}' })).toBe('\n  return a + b;\n');
    expect(cleanCompletion('\n  return a;\n}', 'function f(a) {', { lineRest: '}' })).toBe('\n  return a;\n');
  });
  it('keeps the braces a nested block needs and drops repeated outer ones', () => {
    const block = 'if (a) {\n    run();\n  }';
    expect(cleanCompletion(block, '  ', { following: ['}'] })).toBe(block);
    expect(cleanCompletion('run();\n  }\n}', '    ', { following: ['  }', '}'] })).toBe('run();');
  });
  it('drops the unfinished line of a cut-off reply', () => {
    expect(cleanCompletion('const a = 1;\nconst b = fo', '', { truncated: true })).toBe('const a = 1;');
    expect(cleanCompletion('const a = fo', '', { truncated: true })).toBe('');
  });
  it('keeps one line in the middle of a line', () => {
    expect(cleanCompletion('price * count + 1\nmore()', 'total = ', { lineRest: ' + 1', block: false })).toBe('price * count');
    expect(cleanCompletion('a, b)', 'add(', { lineRest: ')', block: false })).toBe('a, b');
    expect(cleanCompletion('now()', 'at(', { lineRest: ')', block: false })).toBe('now()');
  });
  it('removes fences, text after them, and a repeated prefix without its indentation', () => {
    expect(cleanCompletion('```js\nconst x = 1;\n```\nThis sets x.', '    const ')).toBe('x = 1;');
  });
});

it('removes echoed prompt markers and a repeated opening line', () => {
  expect(cleanCompletion('total += item;<CURSOR>\n  }\n</code>', '    ')).toBe('total += item;');
  expect(cleanCompletion('for (const item of items) {\n    total += item;', '    ', { preceding: ['  for (const item of items) {'] })).toBe('total += item;');
});

it('puts a one-line statement inside empty braces on its own line and drops a repeated comment', () => {
  expect(cleanCompletion('return 1;', 'function f() {', { lineRest: '}' })).toBe('\n  return 1;\n');
  expect(cleanCompletion('a: 1 ', 'const o = {', { lineRest: '}' })).toBe('a: 1');
  expect(cleanCompletion('// Add two numbers.\nconst add = 1;', '', { preceding: ['// Add two numbers.'] })).toBe('const add = 1;');
});
