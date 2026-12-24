import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => ({ ViewColumn: { One: 1 }, window: {} }));
import { renderPanel } from '../src/ui/providerPanel';
import { ProviderRegistry } from '../src/providers/providerRegistry';

describe('provider setup panel', () => {
  it('renders every provider with separate key controls and a restrictive CSP', () => {
    const html = renderPanel(new ProviderRegistry(), 'vscode-webview-resource:');
    for (const id of ['openrouter', 'llm7', 'opencode', 'gemini', 'groq', 'cerebras']) {
      expect(html).toContain(`data-provider="${id}"`);
    }
    expect(html.match(/<button data-action="save"/g)).toHaveLength(6);
    expect(html.match(/<button data-action="remove"/g)).toHaveLength(6);
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("script-src 'nonce-");
    expect(html).toContain('type="password"');
    expect(html).toContain('autocomplete="off"');
    expect(html).toContain('Fallback priority');
    expect(html).toContain('priority-list');
  });
});
