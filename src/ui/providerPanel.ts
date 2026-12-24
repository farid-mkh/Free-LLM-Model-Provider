import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import type { ProviderRegistry } from '../providers/providerRegistry';
import type { CredentialManager } from '../services/credentialManager';
import type { FreeLanguageModelProvider } from '../copilot/languageModelProvider';
import type { ProviderId } from '../types';

type PanelMessage = { type: 'ready' | 'refresh' } | { type: 'fallback'; enabled: boolean } | { type: 'autocomplete'; enabled: boolean; modelId: string } | { type: 'priority'; order: string[] } | { type: 'save' | 'remove'; provider: ProviderId; key?: string };

export class ProviderPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private queue: Promise<void> = Promise.resolve();
  private lastStatus: Record<string, string> = {};
  constructor(private readonly registry: ProviderRegistry, private readonly credentials: CredentialManager, private readonly models: FreeLanguageModelProvider) {}

  show() {
    if (this.panel) { this.panel.reveal(); return; }
    const panel = vscode.window.createWebviewPanel('freeLlm.providers', 'Free LLM Providers', vscode.ViewColumn.One, { enableScripts: true, retainContextWhenHidden: true });
    this.panel = panel;
    panel.webview.html = renderPanel(this.registry, panel.webview.cspSource);
    panel.onDidDispose(() => { if (this.panel === panel) this.panel = undefined; });
    panel.webview.onDidReceiveMessage((message: PanelMessage) => {
      this.queue = this.queue.then(() => this.handle(message)).catch(() => {
        void this.panel?.webview.postMessage({ type: 'notice', text: 'Could not update provider settings. Check the provider status and try again.' });
      });
    });
  }

  private async handle(message: PanelMessage) {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'ready') { await this.refresh(); return; }
    if (message.type === 'refresh') { await this.refresh(); return; }
    if (message.type === 'fallback') {
      if (typeof message.enabled !== 'boolean') return;
      await vscode.workspace.getConfiguration('freeLlm').update('automaticFallback', message.enabled, vscode.ConfigurationTarget.Global);
      await this.publish();
      return;
    }
    if (message.type === 'autocomplete') {
      if (typeof message.enabled !== 'boolean' || typeof message.modelId !== 'string') return;
      const valid = this.models.list().some(model => model.id === message.modelId);
      if (message.enabled && !valid) { await this.panel?.webview.postMessage({ type: 'notice', text: 'Choose a verified free model before enabling autocomplete.' }); await this.publish(); return; }
      const config = vscode.workspace.getConfiguration('freeLlm');
      await config.update('autocompleteModel', valid ? message.modelId : '', vscode.ConfigurationTarget.Global);
      await config.update('autocompleteEnabled', message.enabled && valid, vscode.ConfigurationTarget.Global);
      await this.publish();
      return;
    }
    if (message.type === 'priority') {
      if (!Array.isArray(message.order) || !message.order.every(id => typeof id === 'string')) return;
      const available = new Set(this.models.list().map(model => model.id));
      if (message.order.length !== available.size || new Set(message.order).size !== available.size || message.order.some(id => !available.has(id))) return;
      await vscode.workspace.getConfiguration('freeLlm').update('modelPriority', message.order, vscode.ConfigurationTarget.Global);
      await this.publish();
      return;
    }
    if (message.type !== 'save' && message.type !== 'remove') return;
    if (typeof message.provider !== 'string' || !this.registry.adapters.some(p => p.id === message.provider)) return;
    if (message.type === 'save') {
      if (typeof message.key !== 'string' || !message.key.trim() || message.key.length > 4096) {
        await this.panel?.webview.postMessage({ type: 'notice', text: 'Enter a valid API key before saving.' });
        return;
      }
      await this.credentials.set(message.provider, message.key.trim());
      await this.panel?.webview.postMessage({ type: 'notice', text: `${this.registry.get(message.provider).label} key saved in VS Code SecretStorage.` });
    } else {
      await this.credentials.remove(message.provider);
      await this.panel?.webview.postMessage({ type: 'notice', text: `${this.registry.get(message.provider).label} key removed.` });
    }
    await this.refresh();
  }

  private async refresh() {
    await this.panel?.webview.postMessage({ type: 'loading' });
    this.lastStatus = await this.models.refresh();
    await this.publish();
  }

  private async publish() {
    if (!this.panel) return;
    const providers = await Promise.all(this.registry.adapters.map(async adapter => ({
      id: adapter.id,
      label: adapter.label,
      requiresKey: adapter.requiresKey,
      hasKey: !!(await this.credentials.get(adapter.id)),
      status: this.lastStatus[adapter.id] ?? 'Checking provider…',
      note: adapter.status,
      models: this.models.list().filter(m => m.provider === adapter.id).map(m => m.name)
    })));
    const config = vscode.workspace.getConfiguration('freeLlm');
    const chosen = config.get<string>('autocompleteModel', '');
    const available = this.models.list().some(model => model.id === chosen);
    const listed = this.models.list();
    const priority = config.get<string[]>('modelPriority', []);
    const rank = new Map(priority.map((id, index) => [id, index]));
    const sorted = listed.map((model, index) => ({ model, index })).sort((a, b) => (rank.get(a.model.id) ?? Infinity) - (rank.get(b.model.id) ?? Infinity) || a.index - b.index).map(item => ({ id: item.model.id, name: item.model.name, provider: item.model.provider }));
    await this.panel.webview.postMessage({ type: 'state', providers, total: listed.length, fallbackEnabled: config.get<boolean>('automaticFallback', true), autocompleteEnabled: available && config.get<boolean>('autocompleteEnabled', false), autocompleteModel: available ? chosen : '', autocompleteModels: sorted });
  }

  dispose() { this.panel?.dispose(); }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);
}

export function renderPanel(registry: ProviderRegistry, cspSource: string): string {
  const nonce = randomBytes(16).toString('base64');
  const cards = registry.adapters.map(adapter => `<section class="card" data-provider="${escapeHtml(adapter.id)}" aria-label="${escapeHtml(adapter.label)}">
    <div class="card-head"><h2>${escapeHtml(adapter.label)}</h2><span class="badge" data-role="status">Checking…</span></div>
    <p class="note">${escapeHtml(adapter.status)}</p>
    <p class="key-state" data-role="key-state">Checking key…</p>
    <div class="key-row"><input type="password" data-role="key" aria-label="${escapeHtml(adapter.label)} API key" placeholder="${adapter.requiresKey ? 'Paste API key' : 'Optional API key'}" autocomplete="off" spellcheck="false" />
    <button data-action="save" type="button">Save key</button><button data-action="remove" type="button">Remove key</button></div>
    <div class="models" data-role="models"></div>
  </section>`).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
    <style>
      :root { color-scheme: light dark; }
      body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background); margin: 0; padding: 28px; }
      main { max-width: 1040px; margin: auto; }
      h1 { font-size: 1.65rem; margin: 0 0 8px; } h2 { font-size: 1.1rem; margin: 0; }
      p { line-height: 1.5; } .intro { color: var(--vscode-descriptionForeground); margin: 0 0 20px; }
      .toolbar { display: flex; align-items: center; gap: 12px; margin-bottom: 18px; }
      .autocomplete { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin: 12px 0 6px; } .autocomplete select { min-width: 220px; padding: 6px; color: var(--vscode-dropdown-foreground); background: var(--vscode-dropdown-background); border: 1px solid var(--vscode-dropdown-border); } .autocomplete-note { color: var(--vscode-descriptionForeground); font-size: .85rem; margin: 0 0 16px; }
      .priority-list { list-style: none; padding: 0; margin: 8px 0 16px; max-width: 700px; } .priority-list li { display: flex; align-items: center; gap: 8px; padding: 5px 0; border-bottom: 1px solid var(--vscode-panel-border); } .priority-list span { flex: 1; } .priority-list button { min-width: 34px; }
      .summary { font-weight: 600; } .fallback { display: flex; align-items: center; gap: 8px; font-weight: 600; } .fallback input { flex: 0 0 auto; } .fallback-note { color: var(--vscode-descriptionForeground); font-size: .85rem; margin: 4px 0 16px; } #notice { min-height: 1.4em; color: var(--vscode-descriptionForeground); }
      .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(310px, 1fr)); gap: 14px; }
      .card { border: 1px solid var(--vscode-panel-border); border-radius: 8px; padding: 18px; background: var(--vscode-editorWidget-background); }
      .card-head { display: flex; align-items: start; justify-content: space-between; gap: 8px; }
      .badge { font-size: .8rem; border: 1px solid var(--vscode-panel-border); border-radius: 12px; padding: 3px 8px; max-width: 58%; }
      .badge.good { color: var(--vscode-terminal-ansiGreen); } .badge.warn { color: var(--vscode-editorWarning-foreground); }
      .note, .key-state, .models { color: var(--vscode-descriptionForeground); font-size: .9rem; }
      .note { min-height: 2.8em; margin: 10px 0; } .key-state { margin: 8px 0; }
      .key-row { display: flex; flex-wrap: wrap; gap: 7px; }
      input { flex: 1 1 180px; min-width: 0; padding: 7px 8px; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border); border-radius: 3px; }
      button { padding: 7px 10px; cursor: pointer; color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: 0; border-radius: 3px; }
      button:hover { background: var(--vscode-button-hoverBackground); } button:disabled { opacity: .6; cursor: wait; }
      button[data-action="remove"] { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
      .models { margin-top: 12px; overflow-wrap: anywhere; } .models strong { color: var(--vscode-foreground); }
      footer { color: var(--vscode-descriptionForeground); margin-top: 20px; font-size: .85rem; }
    </style></head><body><main><h1>Free LLM Providers</h1>
    <p class="intro">Add provider keys, check free model availability, then select a verified model in VS Code Chat or Agent. Keys stay in VS Code SecretStorage and are never shown again here.</p>
    <div class="toolbar"><button id="refresh" type="button">Refresh models</button><span class="summary" id="summary" aria-live="polite">Checking providers…</span></div>
    <label class="fallback"><input id="fallback" type="checkbox" /> Automatically try another verified free model on rate limits</label>
    <p class="fallback-note">On by default for Chat and ghost text. Switches only before any answer or tool call appears. Never uses paid models.</p>
    <h2>Fallback priority</h2><p class="fallback-note">The model you select in Chat or for autocomplete is tried first. Use these arrows to order the alternatives.</p><ol id="priority-list" class="priority-list"></ol>
    <div class="autocomplete"><label for="autocomplete-model">Inline autocomplete model</label><select id="autocomplete-model"><option value="">Choose a verified free model</option></select><label><input id="autocomplete-enabled" type="checkbox" /> Enable ghost-text suggestions</label></div>
    <p class="autocomplete-note">Off until you select a model. Sends nearby code to that provider after a short typing pause. Uses your free model quota.</p>
    <div id="notice" role="status" aria-live="polite"></div><div class="grid">${cards}</div>
    <footer>Only live models with verified zero pricing appear in the model picker. A saved key does not guarantee free access. Open Chat → Manage Language Models to change picker visibility.</footer>
    </main><script nonce="${nonce}">
      const vscode = acquireVsCodeApi();
      const cards = [...document.querySelectorAll('[data-provider]')];
      const refresh = document.getElementById('refresh');
      const notice = document.getElementById('notice');
      const summary = document.getElementById('summary');
      const fallback = document.getElementById('fallback');
      const priorityList = document.getElementById('priority-list');
      const autocompleteModel = document.getElementById('autocomplete-model');
      const autocompleteEnabled = document.getElementById('autocomplete-enabled');
      function updateAutocomplete() { vscode.postMessage({ type: 'autocomplete', enabled: autocompleteEnabled.checked, modelId: autocompleteModel.value }); }
      autocompleteModel.addEventListener('change', updateAutocomplete);
      autocompleteEnabled.addEventListener('change', updateAutocomplete);
      fallback.addEventListener('change', () => vscode.postMessage({ type: 'fallback', enabled: fallback.checked }));
      function busy(value) { document.querySelectorAll('button').forEach(button => button.disabled = value); }
      refresh.addEventListener('click', () => { busy(true); vscode.postMessage({ type: 'refresh' }); });
      cards.forEach(card => {
        const input = card.querySelector('[data-role="key"]');
        card.querySelector('[data-action="save"]').addEventListener('click', () => {
          const key = input.value.trim();
          if (!key) { notice.textContent = 'Enter an API key first.'; input.focus(); return; }
          input.value = ''; busy(true); vscode.postMessage({ type: 'save', provider: card.dataset.provider, key });
        });
        card.querySelector('[data-action="remove"]').addEventListener('click', () => {
          input.value = ''; busy(true); vscode.postMessage({ type: 'remove', provider: card.dataset.provider });
        });
      });
      window.addEventListener('message', event => {
        const message = event.data;
        if (message.type === 'notice') { notice.textContent = message.text; busy(false); return; }
        if (message.type === 'loading') { summary.textContent = 'Checking live provider catalogs…'; busy(true); return; }
        if (message.type !== 'state') return;
        fallback.checked = message.fallbackEnabled;
        autocompleteModel.replaceChildren();
        const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = 'Choose a verified free model'; autocompleteModel.append(placeholder);
        for (const model of message.autocompleteModels) { const option = document.createElement('option'); option.value = model.id; option.textContent = model.name + ' (' + model.provider + ')'; autocompleteModel.append(option); }
        priorityList.replaceChildren();
        message.autocompleteModels.forEach((model, index) => {
          const row = document.createElement('li');
          const name = document.createElement('span'); name.textContent = (index + 1) + '. ' + model.name + ' (' + model.provider + ')';
          const up = document.createElement('button'); up.type = 'button'; up.textContent = '↑'; up.title = 'Move up'; up.setAttribute('aria-label', 'Move ' + model.name + ' up'); up.disabled = index === 0;
          const down = document.createElement('button'); down.type = 'button'; down.textContent = '↓'; down.title = 'Move down'; down.setAttribute('aria-label', 'Move ' + model.name + ' down'); down.disabled = index === message.autocompleteModels.length - 1;
          const move = target => { const order = message.autocompleteModels.map(item => item.id); [order[index], order[target]] = [order[target], order[index]]; vscode.postMessage({ type: 'priority', order }); };
          up.addEventListener('click', () => move(index - 1)); down.addEventListener('click', () => move(index + 1));
          row.append(name, up, down); priorityList.append(row);
        });
        autocompleteModel.value = message.autocompleteModel;
        autocompleteEnabled.checked = message.autocompleteEnabled && !!message.autocompleteModel;
        summary.textContent = message.total + ' verified free model' + (message.total === 1 ? '' : 's') + ' available';
        for (const provider of message.providers) {
          const card = cards.find(c => c.dataset.provider === provider.id); if (!card) continue;
          const badge = card.querySelector('[data-role="status"]');
          badge.textContent = provider.status;
          badge.className = 'badge ' + (provider.models.length ? 'good' : 'warn');
          card.querySelector('[data-role="key-state"]').textContent = provider.hasKey ? 'API key saved' : (provider.requiresKey ? 'API key required' : 'Using anonymous access');
          const list = card.querySelector('[data-role="models"]');
          list.replaceChildren();
          if (provider.models.length) {
            const heading = document.createElement('strong'); heading.textContent = 'Available models: ';
            const names = document.createElement('span'); names.textContent = provider.models.slice(0, 8).join(', ') + (provider.models.length > 8 ? ' +' + (provider.models.length - 8) + ' more' : '');
            list.append(heading, names);
          } else list.textContent = 'No verified free models available.';
        }
        busy(false);
      });
      vscode.postMessage({ type: 'ready' });
    </script></body></html>`;
}
