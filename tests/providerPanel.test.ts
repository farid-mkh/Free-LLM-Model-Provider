import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => ({ ViewColumn: { One: 1 }, window: {} }));
import { renderPanel } from '../src/ui/providerPanel';
import { ProviderRegistry } from '../src/providers/providerRegistry';

describe('provider setup panel', () => {
  it('renders two tabs with one key field and a restrictive CSP', () => {
    const html = renderPanel(new ProviderRegistry(), 'vscode-webview-resource:', '0.2.22');
    for (const id of ['ollama', 'openrouter', 'llm7', 'zai', 'gemini', 'groq', 'cerebras', 'kilo']) {
      expect(html).toContain(`<option value="${id}">`);
    }
    expect(html).toContain('v0.2.22');
    expect(html).toContain('id="show-diagnostics"');
    expect(html).toContain('id="selected-models"');
    expect(html).toContain('id="key-feedback"');
    expect(html).toContain("actions.className = 'priority-actions'");
    expect(html).toContain("up.className = 'move-button up'");
    expect(html.match(/class="open-key-page link-button"/g)).toHaveLength(8);
    expect(html.match(/class="provider-switch"/g)).toHaveLength(1);
    expect(html).toContain('Install Ollama ↗');
    expect(html).toContain('02 Connect providers');
    expect(html).toContain('03 Model priority');
    expect(html).toContain('How long to wait when a provider sends nothing, in milliseconds.');
    expect(html).toContain('id="tab-keys"');
    expect(html).toContain('id="tab-order"');
    expect(html.match(/<input id="key" type="password"/g)).toHaveLength(1);
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("script-src 'nonce-");
    expect(html).toContain('type="password"');
    expect(html).toContain('autocomplete="off"');
    expect(html).toContain('Model priority');
    expect(html).toContain('priority-list');
    expect(html).toContain('row.draggable = true');
    expect(html).toContain('Saving model order…');
    expect(html).toContain('Model order saved.');
    expect(html).toContain('temporarily unavailable');
    expect(html).toContain('******** (saved; type to replace)');
    expect(html).toContain('renderPriority(message.autocompleteModels)');
    expect(html.indexOf('id="autocomplete-controls"')).toBeLessThan(html.indexOf('class="tabs"'));
    expect(html).toContain('id="show-copilot"');
    expect(html.indexOf('<h2>Chat fallback</h2>')).toBeLessThan(html.indexOf('class="tabs"'));
    const script = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)?.[1];
    expect(script).toBeDefined();
    expect(() => new Function(script ?? '')).not.toThrow();
  });
});
