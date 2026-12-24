import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import type { ProviderRegistry } from '../providers/providerRegistry';
import type { CredentialManager } from '../services/credentialManager';
import type { FreeLanguageModelProvider } from '../copilot/languageModelProvider';
import type { ProviderId } from '../types';
import type { AutocompletePreferences } from '../services/autocompletePreferences';
import type { TimeoutPreferences } from '../services/timeoutPreferences';

type PanelMessage = { type: 'ready' | 'refresh' } | { type: 'timeout'; value: number } | { type: 'fallback'; enabled: boolean } | { type: 'autocomplete'; enabled: boolean; modelId: string } | { type: 'priority'; order: string[] } | { type: 'copilot'; enabled: boolean } | { type: 'save' | 'remove'; provider: ProviderId; key?: string };

export class ProviderPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private queue: Promise<void> = Promise.resolve();
  private lastStatus: Record<string, string> = {};
  constructor(private readonly registry: ProviderRegistry, private readonly credentials: CredentialManager, private readonly models: FreeLanguageModelProvider, private readonly autocomplete: AutocompletePreferences, private readonly timeout: TimeoutPreferences, private readonly version = 'development') {}

  show() {
    if (this.panel) { this.panel.reveal(); return; }
    const panel = vscode.window.createWebviewPanel('freeLlm.providers', 'Free LLM Providers', vscode.ViewColumn.One, { enableScripts: true, retainContextWhenHidden: true });
    this.panel = panel;
    panel.webview.html = renderPanel(this.registry, panel.webview.cspSource, this.version);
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
    if (message.type === 'timeout') {
      if (!Number.isInteger(message.value) || message.value < 1000 || message.value > 300000) { await this.panel?.webview.postMessage({ type: 'notice', text: 'Timeout must be between 1,000 and 300,000 milliseconds.' }); return; }
      await this.timeout.set(message.value);
      await this.publish();
      await this.panel?.webview.postMessage({ type: 'notice', text: 'Request timeout saved.' });
      return;
    }
    if (message.type === 'copilot') {
      if (typeof message.enabled !== 'boolean') return;
      await vscode.workspace.getConfiguration('freeLlm').update('showInCopilot', message.enabled, vscode.ConfigurationTarget.Global);
      this.models.notifyChatVisibilityChanged();
      await this.publish();
      return;
    }
    if (message.type === 'fallback') {
      if (typeof message.enabled !== 'boolean') return;
      await vscode.workspace.getConfiguration('freeLlm').update('automaticFallback', message.enabled, vscode.ConfigurationTarget.Global);
      await this.publish();
      return;
    }
    if (message.type === 'autocomplete') {
      if (typeof message.enabled !== 'boolean' || typeof message.modelId !== 'string') return;
      const valid = this.models.list().some(model => model.id === message.modelId);
      const config = vscode.workspace.getConfiguration('freeLlm');
      // Persist the user's toggle even before a model is available. Inference still requires a verified model.
      await this.autocomplete.setEnabled(message.enabled);
      if (valid || !message.modelId) await this.autocomplete.setModel(message.modelId);
      if (valid) {
        const ordered = [message.modelId, ...this.models.list().map(model => model.id).filter(id => id !== message.modelId)];
        const priority = config.get<string[]>('modelPriority', []);
        ordered.splice(1, ordered.length - 1, ...ordered.slice(1).sort((a, b) => {
          const left = priority.indexOf(a), right = priority.indexOf(b);
          return (left < 0 ? Infinity : left) - (right < 0 ? Infinity : right);
        }));
        await config.update('modelPriority', ordered, vscode.ConfigurationTarget.Global);
      }
      await this.publish();
      await this.panel?.webview.postMessage({ type: 'notice', text: 'Autocomplete choice saved.' });
      return;
    }
    if (message.type === 'priority') {
      if (!Array.isArray(message.order) || !message.order.every(id => typeof id === 'string')) return;
      const available = this.models.list().map(model => model.id);
      const requested = [...new Set(message.order)].filter(id => available.includes(id));
      if (!requested.length) { await this.panel?.webview.postMessage({ type: 'notice', text: 'No verified models are available to reorder. Refresh models and try again.' }); await this.publish(); return; }
      const order = [...requested, ...available.filter(id => !requested.includes(id))];
      const config = vscode.workspace.getConfiguration('freeLlm');
      await config.update('modelPriority', order, vscode.ConfigurationTarget.Global);
      if (order[0] && this.autocomplete.model() !== order[0]) await this.autocomplete.setModel(order[0]);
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
    const chosen = this.autocomplete.model();
    const available = this.models.list().some(model => model.id === chosen);
    const listed = this.models.list();
    const priority = config.get<string[]>('modelPriority', []);
    const rank = new Map(priority.map((id, index) => [id, index]));
    const sorted = listed.map((model, index) => ({ model, index })).sort((a, b) => (rank.get(a.model.id) ?? Infinity) - (rank.get(b.model.id) ?? Infinity) || a.index - b.index).map(item => ({ id: item.model.id, name: item.model.name, provider: item.model.provider }));
    await this.panel.webview.postMessage({ type: 'state', providers, total: listed.length, fallbackEnabled: config.get<boolean>('automaticFallback', true), showInCopilot: config.get<boolean>('showInCopilot', true), autocompleteEnabled: this.autocomplete.enabled(), autocompleteModel: chosen, autocompleteModelAvailable: available, autocompleteModels: sorted, timeoutMs: this.timeout.value() });
  }

  dispose() { this.panel?.dispose(); }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);
}

export function renderPanel(registry: ProviderRegistry, cspSource: string, version = 'development'): string {
  const nonce = randomBytes(16).toString('base64');
  const providerOptions = registry.adapters.map(adapter => `<option value="${escapeHtml(adapter.id)}">${escapeHtml(adapter.label)}</option>`).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <style>
    :root { color-scheme: light dark; }
    body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background); margin: 0; padding: 26px; }
    main { max-width: 860px; margin: auto; } h1 { margin: 0 0 8px; font-size: 1.6rem; } h2 { font-size: 1.1rem; margin: 22px 0 8px; }
    p { line-height: 1.5; } .muted { color: var(--vscode-descriptionForeground); }
    .toolbar, .row, .tabs { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
    .toolbar { justify-content: space-between; margin: 12px 0; } .tabs { border-bottom: 1px solid var(--vscode-panel-border); margin: 14px 0 20px; }
    .tabs button { background: transparent; color: var(--vscode-foreground); border-radius: 0; border-bottom: 2px solid transparent; }
    .tabs button[aria-selected="true"] { border-bottom-color: var(--vscode-focusBorder); font-weight: 700; }
    [role="tabpanel"][hidden] { display: none; } .card { border: 1px solid var(--vscode-panel-border); border-radius: 7px; padding: 18px; background: var(--vscode-editorWidget-background); }
    label { font-weight: 600; } .stack { display: grid; gap: 8px; max-width: 630px; }
    input[type="password"], input[type="number"], select { color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border); border-radius: 3px; padding: 7px; }
    input[type="password"] { flex: 1 1 220px; min-width: 0; } select { min-width: 230px; max-width: 100%; }
    button { padding: 7px 11px; cursor: pointer; color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: 0; border-radius: 3px; }
    button:hover { background: var(--vscode-button-hoverBackground); } button:disabled { opacity: .55; cursor: wait; }
    #remove-key { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
    #notice { min-height: 1.5em; color: var(--vscode-descriptionForeground); }
    .status-list, .priority-list { list-style: none; padding: 0; margin: 8px 0; }
    .status-list li, .priority-list li { display: flex; align-items: center; gap: 8px; border-bottom: 1px solid var(--vscode-panel-border); padding: 8px 0; cursor: grab; } .priority-list li:active { cursor: grabbing; } .priority-list li.dragging { opacity: .5; } .priority-list li.drop-target { border-top: 2px solid var(--vscode-focusBorder); }
    .status-list strong { min-width: 110px; } .priority-list span { flex: 1; } .priority-list button { min-width: 32px; }
    .status-list small { color: var(--vscode-descriptionForeground); } .switch { display: flex; align-items: center; gap: 8px; margin: 14px 0 6px; }
    footer { margin-top: 20px; font-size: .85rem; color: var(--vscode-descriptionForeground); }
  </style></head><body><main>
    <h1>Free LLM Providers <small class="muted">v${escapeHtml(version)}</small></h1><p class="muted">Manage keys and choose how verified free models are used in Chat and inline autocomplete.</p>
    <div class="toolbar"><span id="summary" aria-live="polite">Checking providers…</span><button id="refresh" type="button">Refresh models</button></div>
    <section id="autocomplete-controls" class="card">
      <h2>Inline autocomplete</h2><div class="stack"><label for="autocomplete-model">First model</label>
      <select id="autocomplete-model"><option value="">Choose a verified free model</option></select><span id="autocomplete-status" class="muted" role="status"></span></div>
      <label class="switch"><input id="autocomplete-enabled" type="checkbox" /> Enable ghost-text suggestions</label>
      <p class="muted">Autocomplete always tries the verified free alternatives below if the first model is rate limited before any suggestion appears.</p>
      <h2>Chat fallback</h2><label class="switch"><input id="fallback" type="checkbox" /> Automatically try another verified free model on rate limits</label>
      <p class="muted">On by default for Chat. Switching stops after text or a tool call appears. Paid models are never selected.</p>
      <label class="switch"><input id="show-copilot" type="checkbox" /> Show verified free models in Copilot Chat and Agent</label>
      <p class="muted">Turn this off to hide models from the Chat picker. Inline autocomplete can stay enabled.</p>
    </section>
    <div class="tabs" role="tablist" aria-label="Provider settings">
      <button id="tab-keys" role="tab" aria-selected="true" aria-controls="panel-keys" type="button">API Keys</button>
      <button id="tab-order" role="tab" aria-selected="false" aria-controls="panel-order" type="button">Model Order</button>
    </div>
    <div id="notice" role="status" aria-live="polite"></div>
    <section id="panel-keys" role="tabpanel" aria-labelledby="tab-keys" class="card">
      <div class="stack"><label for="provider">Provider</label><select id="provider">${providerOptions}</select>
      <span id="key-state" class="muted">Checking key…</span><span id="provider-note" class="muted"></span>
      <label for="key">API key</label></div>
      <div class="row"><input id="key" type="password" placeholder="Paste one provider API key" autocomplete="off" spellcheck="false" />
      <button id="save-key" type="button">Save key</button><button id="remove-key" type="button">Remove key</button></div>
      <h2>Request timeout</h2><div class="stack"><label for="request-timeout">Maximum time for provider requests in milliseconds.</label><div class="row"><input id="request-timeout" type="number" min="1000" max="300000" step="1000" value="60000" /><button id="save-timeout" type="button">Save timeout</button></div></div>
      <h2>Provider status</h2><ul id="status-list" class="status-list"></ul>
    </section>
    <section id="panel-order" role="tabpanel" aria-labelledby="tab-order" class="card" hidden>
      <h2>Model priority</h2><p class="muted">Drag any model to reorder it, or use the arrow buttons. The top model becomes the first autocomplete model; the rest are fallback choices.</p>
      <ol id="priority-list" class="priority-list"></ol>
    </section>
    <footer>Keys are stored in VS Code SecretStorage and never shown again. Only verified zero-price models appear. Open Chat → Manage Language Models to control picker visibility.</footer>
  </main><script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const byId = id => document.getElementById(id);
    const providerSelect = byId('provider'), keyInput = byId('key'), notice = byId('notice');
    const firstModel = byId('autocomplete-model'), autocompleteEnabled = byId('autocomplete-enabled');
    const fallback = byId('fallback'), showCopilot = byId('show-copilot'), priorityList = byId('priority-list');
    let state = null;
    function setTab(name) {
      for (const id of ['keys', 'order']) {
        byId('tab-' + id).setAttribute('aria-selected', String(id === name));
        byId('panel-' + id).hidden = id !== name;
      }
    }
    byId('tab-keys').addEventListener('click', () => setTab('keys'));
    byId('tab-order').addEventListener('click', () => setTab('order'));
    function busy(value) { for (const button of document.querySelectorAll('button:not([role="tab"])')) button.disabled = value; }
    byId('refresh').addEventListener('click', () => { busy(true); vscode.postMessage({ type: 'refresh' }); });
    byId('save-key').addEventListener('click', () => {
      const key = keyInput.value.trim(); if (!key) { notice.textContent = 'Enter an API key first.'; keyInput.focus(); return; }
      keyInput.value = ''; busy(true); vscode.postMessage({ type: 'save', provider: providerSelect.value, key });
    });
    byId('remove-key').addEventListener('click', () => { keyInput.value = ''; busy(true); vscode.postMessage({ type: 'remove', provider: providerSelect.value }); });
    byId('save-timeout').addEventListener('click', () => {
      const value = Number(byId('request-timeout').value);
      if (!Number.isInteger(value) || value < 1000 || value > 300000) { notice.textContent = 'Timeout must be between 1,000 and 300,000 milliseconds.'; return; }
      vscode.postMessage({ type: 'timeout', value });
    });
    function showProvider() {
      const item = state?.providers.find(p => p.id === providerSelect.value); if (!item) return;
      byId('key-state').textContent = item.hasKey ? 'API key saved' : (item.requiresKey ? 'API key required' : 'Key optional; anonymous access may work');
      keyInput.placeholder = item.hasKey ? '******** (saved; type to replace)' : 'Paste one provider API key';
      byId('provider-note').textContent = item.note + ' ' + item.status;
    }
    providerSelect.addEventListener('change', () => { keyInput.value = ''; showProvider(); });
    function updateAutocomplete() { vscode.postMessage({ type: 'autocomplete', enabled: autocompleteEnabled.checked, modelId: firstModel.value }); }
    firstModel.addEventListener('change', updateAutocomplete);
    autocompleteEnabled.addEventListener('change', updateAutocomplete);
    fallback.addEventListener('change', () => vscode.postMessage({ type: 'fallback', enabled: fallback.checked }));
    showCopilot.addEventListener('change', () => vscode.postMessage({ type: 'copilot', enabled: showCopilot.checked }));
    function submitOrder(order) {
      if (!state || order.length < 2) return;
      const lookup = new Map(state.autocompleteModels.map(model => [model.id, model]));
      state.autocompleteModels = order.map(id => lookup.get(id)).filter(Boolean);
      state.autocompleteModel = order[0];
      firstModel.value = order[0];
      renderPriority(state.autocompleteModels);
      notice.textContent = 'Saving model order…';
      vscode.postMessage({ type: 'priority', order });
    }
    function renderPriority(models) {
      priorityList.replaceChildren();
      models.forEach((item, index) => {
        const row = document.createElement('li'), name = document.createElement('span');
        row.draggable = true; row.dataset.modelId = item.id; row.title = 'Drag to reorder';
        name.textContent = (index + 1) + '. ' + item.name + ' (' + item.provider + ')';
        const up = document.createElement('button'), down = document.createElement('button');
        up.type = down.type = 'button'; up.textContent = '↑'; down.textContent = '↓';
        up.title = 'Move up'; down.title = 'Move down';
        up.setAttribute('aria-label', 'Move ' + item.name + ' up');
        down.setAttribute('aria-label', 'Move ' + item.name + ' down');
        up.disabled = index === 0; down.disabled = index === models.length - 1;
        const move = target => { const order = models.map(model => model.id); [order[index], order[target]] = [order[target], order[index]]; submitOrder(order); };
        up.addEventListener('click', () => move(index - 1)); down.addEventListener('click', () => move(index + 1));
        row.addEventListener('dragstart', event => { row.classList.add('dragging'); event.dataTransfer.setData('text/plain', item.id); event.dataTransfer.effectAllowed = 'move'; });
        row.addEventListener('dragend', () => row.classList.remove('dragging'));
        row.addEventListener('dragover', event => { event.preventDefault(); row.classList.add('drop-target'); event.dataTransfer.dropEffect = 'move'; });
        row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
        row.addEventListener('drop', event => {
          event.preventDefault(); row.classList.remove('drop-target');
          const source = models.findIndex(model => model.id === event.dataTransfer.getData('text/plain'));
          if (source < 0 || source === index) return;
          const order = models.map(model => model.id), dragged = order.splice(source, 1)[0];
          order.splice(index, 0, dragged); submitOrder(order);
        });
        row.append(name, up, down); priorityList.append(row);
      });
      if (models.length < 2) { const row = document.createElement('li'); row.textContent = models.length ? 'Add another verified free model to set fallback priority.' : 'No verified free models are available to order.'; priorityList.append(row); }
    }
    window.addEventListener('message', event => {
      const message = event.data;
      if (message.type === 'notice') { notice.textContent = message.text; busy(false); return; }
      if (message.type === 'loading') { byId('summary').textContent = 'Checking live provider catalogs…'; busy(true); return; }
      if (message.type !== 'state') return;
      state = message;
      byId('request-timeout').value = String(message.timeoutMs);
      byId('summary').textContent = message.total + ' verified free model' + (message.total === 1 ? '' : 's') + ' available';
      showProvider();
      const statuses = byId('status-list'); statuses.replaceChildren();
      for (const item of message.providers) {
        const row = document.createElement('li'), name = document.createElement('strong'), detail = document.createElement('small');
        name.textContent = item.label; detail.textContent = item.status + (item.hasKey ? ' · key saved' : '');
        row.append(name, detail); statuses.append(row);
      }
      firstModel.replaceChildren();
      const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = 'Choose a verified free model'; firstModel.append(placeholder);
      for (const item of message.autocompleteModels) {
        const option = document.createElement('option'); option.value = item.id; option.textContent = item.name + ' (' + item.provider + ')'; firstModel.append(option);
      }
      if (message.autocompleteModel && !message.autocompleteModelAvailable) {
        const unavailable = document.createElement('option'); unavailable.value = message.autocompleteModel; unavailable.textContent = message.autocompleteModel + ' (temporarily unavailable)'; firstModel.append(unavailable);
      }
      firstModel.value = message.autocompleteModel; autocompleteEnabled.checked = message.autocompleteEnabled;
      byId('autocomplete-status').textContent = message.autocompleteModel && !message.autocompleteModelAvailable ? 'Selected model is unavailable right now. Autocomplete will resume when it is verified free again.' : (message.autocompleteEnabled && !message.autocompleteModel ? 'Enabled. Choose a verified free first model to receive suggestions.' : '');
      fallback.checked = message.fallbackEnabled; showCopilot.checked = message.showInCopilot;
      renderPriority(message.autocompleteModels);
      if (notice.textContent === 'Saving model order…') notice.textContent = 'Model order saved.';
      busy(false);
    });
    vscode.postMessage({ type: 'ready' });
  </script></body></html>`;
}
