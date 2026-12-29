import * as vscode from 'vscode';
import { sortByBenchmarks } from '../services/benchmarkOrder';
import { orderFallbackModels } from '../copilot/languageModelProvider';
import { randomBytes } from 'node:crypto';
import type { ProviderRegistry } from '../providers/providerRegistry';
import type { CredentialManager } from '../services/credentialManager';
import type { FreeLanguageModelProvider } from '../copilot/languageModelProvider';
import type { ProviderId } from '../types';
import type { AutocompletePreferences } from '../services/autocompletePreferences';
import type { TimeoutPreferences } from '../services/timeoutPreferences';
import { providerKeyLinks } from './providerKeyLinks';
import { ProviderError } from '../types';

type PanelMessage = { type: 'ready' | 'refresh' | 'diagnostics' } | { type: 'openKeyPage'; provider: ProviderId } | { type: 'timeout'; value: number } | { type: 'benchmarkSort' } | { type: 'fallback'; enabled: boolean } | { type: 'autocomplete'; enabled: boolean; modelId: string } | { type: 'priority'; order: string[] } | { type: 'toolModel'; modelId: string } | { type: 'copilot' | 'noTraining'; enabled: boolean } | { type: 'enable'; provider: ProviderId; enabled: boolean } | { type: 'save' | 'remove'; provider: ProviderId; key?: string };

/** Providers whose key is saved only after the user confirms that requests will not be billed. */
const confirmations: Partial<Record<ProviderId, { title: string; confirm: string; detail: string }>> = {
  gemini: { title: 'Use this Gemini key on the free tier?', confirm: 'This project has no billing', detail: 'The extension cannot check billing. If the key\'s project has billing enabled, requests can be charged.\n\nGoogle may use free-tier prompts and code to improve its products, and human reviewers may read them. Automatic fallback and autocomplete can send requests to Gemini.' },
  groq: { title: 'Use this Groq key on the Free plan?', confirm: 'This account is on the Free plan', detail: 'The extension cannot check your plan. If the key\'s organization is on a paid plan, requests can be charged.\n\nAutomatic fallback and autocomplete can send your code to Groq.' }
};

export class ProviderPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private queue: Promise<void> = Promise.resolve();
  private lastStatus: Record<string, string> = {};
  constructor(private readonly registry: ProviderRegistry, private readonly credentials: CredentialManager, private readonly models: FreeLanguageModelProvider, private readonly autocomplete: AutocompletePreferences, private readonly timeout: TimeoutPreferences, private readonly version = 'development', private readonly state?: vscode.Memento) {}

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
    if (message.type === 'ready') { await this.refresh(true); return; }
    if (message.type === 'refresh') { await this.refresh(); return; }
    if (message.type === 'diagnostics') { await vscode.commands.executeCommand('freeLlm.showDiagnostics'); return; }
    if (message.type === 'openKeyPage') {
      if (typeof message.provider !== 'string' || !this.registry.adapters.some(adapter => adapter.id === message.provider)) return;
      await vscode.env.openExternal(vscode.Uri.parse(providerKeyLinks[message.provider].url));
      return;
    }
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
    if (message.type === 'enable') {
      if (typeof message.enabled !== 'boolean' || !this.registry.adapters.some(adapter => adapter.id === message.provider && adapter.optIn)) return;
      await this.state?.update(`provider.${message.provider}.enabled`, message.enabled);
      await this.refresh(true);
      return;
    }
    if (message.type === 'noTraining') {
      if (typeof message.enabled !== 'boolean') return;
      await vscode.workspace.getConfiguration('freeLlm').update('noTraining', message.enabled, vscode.ConfigurationTarget.Global);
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
      // Persist the user's toggle even before a model is available. Inference still requires a verified model.
      await this.autocomplete.setEnabled(message.enabled);
      if (valid || !message.modelId) await this.autocomplete.setModel(message.modelId);
      await this.publish();
      await this.panel?.webview.postMessage({ type: 'notice', text: 'Autocomplete choice saved.' });
      return;
    }
    if (message.type === 'toolModel') {
      if (typeof message.modelId !== 'string' || (message.modelId && !this.models.list().some(model => model.id === message.modelId))) return;
      await this.autocomplete.setToolModel(message.modelId);
      await this.publish();
      await this.panel?.webview.postMessage({ type: 'notice', text: 'Tools model saved.' });
      return;
    }
    if (message.type === 'benchmarkSort') {
      const config = vscode.workspace.getConfiguration('freeLlm');
      const listed = this.models.list();
      if (!listed.length) { await this.panel?.webview.postMessage({ type: 'notice', text: 'No verified models are available to sort. Refresh models and try again.' }); return; }
      // Sort from the order on screen, so models in the same tier stay where the user put them.
      const order = sortByBenchmarks(orderFallbackModels(listed, config.get<string[]>('modelPriority', []))).map(model => model.id);
      await config.update('modelPriority', order, vscode.ConfigurationTarget.Global);
      await this.publish();
      await this.panel?.webview.postMessage({ type: 'notice', text: 'Sorted by published benchmarks. You can still move models.' });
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
      await this.publish();
      return;
    }
    if (message.type !== 'save' && message.type !== 'remove') return;
    if (typeof message.provider !== 'string' || !this.registry.adapters.some(p => p.id === message.provider)) return;
    if (message.provider === 'ollama' || this.registry.get(message.provider).optIn) return;
    if (message.type === 'save') {
      if (typeof message.key !== 'string' || !message.key.trim() || message.key.length > 4096) {
        await this.panel?.webview.postMessage({ type: 'notice', scope: 'key', text: 'Enter a valid API key before saving.' });
        return;
      }
      const prompt = confirmations[message.provider];
      if (!prompt) { await this.saveKey(message.provider, message.key); return; }
      // These APIs cannot show whether an account is billed, so the user has to confirm it for each key.
      const { confirm, title, detail } = prompt, flag = `${message.provider}.freeTierConfirmed`;
      const choice = await vscode.window.showWarningMessage(title, { modal: true, detail }, confirm);
      if (choice !== confirm) { await this.panel?.webview.postMessage({ type: 'notice', scope: 'key', text: `${this.registry.get(message.provider).label} key was not saved: the free tier was not confirmed.` }); return; }
      const before = this.state?.get<boolean>(flag) === true;
      await this.state?.update(flag, true);
      let saved = false;
      try { saved = await this.saveKey(message.provider, message.key); }
      finally {
        if (!saved && !before) { await this.state?.update(flag, false); await this.refresh(); }
      }
      return;
    } else {
      await this.credentials.remove(message.provider);
      if (confirmations[message.provider]) await this.state?.update(`${message.provider}.freeTierConfirmed`, false);
      await this.panel?.webview.postMessage({ type: 'notice', scope: 'key', text: `${this.registry.get(message.provider).label} key removed.` });
    }
    await this.refresh();
  }

  private async saveKey(provider: ProviderId, key: string): Promise<boolean> {
      const adapter = this.registry.get(provider);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeout.value());
      let eligible: Awaited<ReturnType<typeof adapter.discover>>;
      await this.panel?.webview.postMessage({ type: 'loading', scope: 'key' });
      try {
        if (adapter.validateCredential) await adapter.validateCredential(key.trim(), controller.signal);
        eligible = await adapter.discover(key.trim(), controller.signal);
      }
      catch (error) {
        const detail = controller.signal.aborted ? 'The model check timed out.' : error instanceof ProviderError ? error.message : 'The provider model check failed.';
        await this.panel?.webview.postMessage({ type: 'notice', scope: 'key', text: `${adapter.label} key was not saved. ${detail}` });
        return false;
      } finally { clearTimeout(timer); }
      if (!eligible.length) {
        await this.panel?.webview.postMessage({ type: 'notice', scope: 'key', text: `${adapter.label} key was not saved: no verified free models are available through this provider.` });
        return false;
      }
      const previous = await this.credentials.get(provider);
      await this.credentials.set(provider, key.trim());
      try {
        await this.refresh();
        const added = this.models.list().filter(model => model.provider === provider);
        if (!added.length) {
          if (previous) await this.credentials.set(provider, previous);
          else await this.credentials.remove(provider);
          await this.refresh();
          await this.panel?.webview.postMessage({ type: 'notice', scope: 'key', text: `${adapter.label} key was not saved: no verified free models appeared after refresh. Your previous key was kept.` });
          return false;
        }
        await this.panel?.webview.postMessage({ type: 'keySaved', provider: provider });
        await this.panel?.webview.postMessage({ type: 'notice', scope: 'key', text: `${adapter.label} key saved. ${added.length} ${confirmations[provider] ? 'free-tier' : 'verified free'} model${added.length === 1 ? '' : 's'} available: ${added.map(model => model.name).join(', ')}.` });
        return true;
      } catch (error) {
        if (previous) await this.credentials.set(provider, previous);
        else await this.credentials.remove(provider);
        throw error;
      }
  }

  private async refresh(keepCooldowns = false) {
    await this.panel?.webview.postMessage({ type: 'loading' });
    this.lastStatus = await this.models.refresh(keepCooldowns);
    await this.publish();
  }

  private async publish() {
    if (!this.panel) return;
    const providers = await Promise.all(this.registry.adapters.map(async adapter => ({
      id: adapter.id,
      label: adapter.label,
      requiresKey: adapter.requiresKey,
      optIn: !!adapter.optIn,
      enabled: !!adapter.enabled?.(),
      hasKey: !!(await this.credentials.get(adapter.id)),
      status: this.lastStatus[adapter.id] ?? 'Checking provider…',
      note: adapter.status,
      keyGuidance: providerKeyLinks[adapter.id].guidance,
      models: this.models.list().filter(m => m.provider === adapter.id).map(m => m.name)
    })));
    const config = vscode.workspace.getConfiguration('freeLlm');
    const chosen = this.autocomplete.model();
    const available = this.models.list().some(model => model.id === chosen);
    const listed = this.models.list();
    const noTraining = config.get<boolean>('noTraining', false);
    const priority = config.get<string[]>('modelPriority', []);
    const rank = new Map(priority.map((id, index) => [id, index]));
    const sorted = listed.map((model, index) => ({ model, index })).sort((a, b) => (rank.get(a.model.id) ?? Infinity) - (rank.get(b.model.id) ?? Infinity) || a.index - b.index).map(item => ({ id: item.model.id, name: item.model.name, provider: item.model.provider, skipped: noTraining && !this.registry.adapters.find(adapter => adapter.id === item.model.provider)?.noTraining }));
    await this.panel.webview.postMessage({ type: 'state', providers, total: listed.length, noTraining, fallbackEnabled: config.get<boolean>('automaticFallback', true), showInCopilot: config.get<boolean>('showInCopilot', true), autocompleteEnabled: this.autocomplete.enabled(), autocompleteModel: chosen, autocompleteModelAvailable: available, autocompleteModels: sorted, toolModel: this.autocomplete.toolModel?.() ?? '', timeoutMs: this.timeout.value() });
  }

  updateState() { return this.publish(); }

  dispose() { this.panel?.dispose(); }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);
}

export function renderPanel(registry: ProviderRegistry, cspSource: string, version = 'development'): string {
  const nonce = randomBytes(16).toString('base64');
  const providerOptions = registry.adapters.map(adapter => `<option value="${escapeHtml(adapter.id)}">${escapeHtml(adapter.label)}</option>`).join('');
  const providerCards = registry.adapters.map(adapter => `<article class="provider-card" data-provider="${escapeHtml(adapter.id)}"><div class="provider-head"><strong>${escapeHtml(adapter.label)}</strong><span class="provider-badge">Checking…</span></div><p class="provider-detail">Checking provider…</p><div class="provider-actions">${adapter.optIn ? `<label class="switch"><input type="checkbox" class="provider-switch" data-provider="${escapeHtml(adapter.id)}" /> Use without a key</label>` : `<button type="button" class="choose-provider secondary" data-provider="${escapeHtml(adapter.id)}">${adapter.id === 'ollama' ? 'Local setup' : adapter.requiresKey ? 'Add or update key' : 'Set optional key'}</button>`}<button type="button" class="open-key-page link-button" data-provider="${escapeHtml(adapter.id)}">${adapter.id === 'ollama' ? 'Install Ollama ↗' : adapter.optIn ? 'Limits and privacy ↗' : adapter.requiresKey ? 'Get API key ↗' : 'Key dashboard ↗'}</button></div></article>`).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <style>
    :root { color-scheme: light dark; }
    body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background); margin: 0; padding: 26px; }
    main { max-width: 960px; margin: auto; } h1 { margin: 0 0 8px; font-size: 1.7rem; } h2 { font-size: 1.1rem; margin: 0 0 8px; }
    p { line-height: 1.5; } .muted { color: var(--vscode-descriptionForeground); }
    .toolbar, .row, .tabs { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
    .toolbar { justify-content: space-between; margin: 14px 0 22px; } .tabs { border-bottom: 1px solid var(--vscode-panel-border); margin: 24px 0 16px; }
    .tabs button { background: transparent; color: var(--vscode-foreground); border-radius: 0; border-bottom: 2px solid transparent; }
    .tabs button[aria-selected="true"] { border-bottom-color: var(--vscode-focusBorder); font-weight: 700; }
    [hidden] { display: none !important; } .card { border: 1px solid var(--vscode-panel-border); border-radius: 8px; padding: 20px; background: var(--vscode-editorWidget-background); }
    .hero { border-bottom: 1px solid var(--vscode-panel-border); padding-bottom: 12px; } .hero p { margin: 0; max-width: 680px; }
    .section-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
    .section-heading p { margin: 0 0 12px; } .section-number { color: var(--vscode-textLink-foreground); margin-right: 8px; }
    .control-grid { display: grid; grid-template-columns: minmax(200px, 1fr) minmax(260px, 1.3fr); gap: 20px; }
    .control-grid .stack { align-content: start; } .choice-list { display: grid; gap: 4px; }
    .subsection { border-top: 1px solid var(--vscode-panel-border); margin-top: 20px; padding-top: 18px; }
    .provider-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(255px, 1fr)); grid-auto-rows: 1fr; align-items: stretch; gap: 10px; margin: 12px 0 20px; }
    .provider-card { display: grid; grid-template-rows: auto minmax(0, 1fr) auto; gap: 10px; min-height: 190px; border: 1px solid var(--vscode-panel-border); border-radius: 6px; padding: 14px; background: var(--vscode-editor-background); }
    .provider-card.selected { border-color: var(--vscode-focusBorder); }
    .provider-head { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; gap: 8px; min-height: 42px; }
    .provider-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: stretch; gap: 8px; }
    .provider-badge { font-size: .78rem; border-radius: 12px; padding: 3px 8px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
    .provider-detail { color: var(--vscode-descriptionForeground); font-size: .85rem; margin: 0; }
    .provider-actions button { font-size: .85rem; min-height: 42px; overflow-wrap: anywhere; } .key-editor { border-top: 1px solid var(--vscode-panel-border); padding-top: 18px; }
    .selected-models { margin-top: 18px; } .selected-models ul { margin: 8px 0 0; padding-left: 20px; columns: 2; column-gap: 24px; } .selected-models li { break-inside: avoid; margin: 3px 0; overflow-wrap: anywhere; }
    .key-editor .row { margin-top: 10px; } details { margin-top: 18px; } summary { cursor: pointer; font-weight: 600; }
    .link-button { background: transparent; color: var(--vscode-textLink-foreground); padding: 5px 0; } .link-button:hover { background: transparent; text-decoration: underline; }
    .secondary { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
    @media (max-width: 650px) { body { padding: 16px; } .control-grid { grid-template-columns: 1fr; } }
    label { font-weight: 600; } .stack { display: grid; gap: 8px; max-width: 630px; }
    input[type="password"], input[type="number"], select { color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border); border-radius: 3px; padding: 7px; }
    input[type="password"] { flex: 1 1 220px; min-width: 0; } select { min-width: 230px; max-width: 100%; }
    button { padding: 7px 11px; cursor: pointer; color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: 0; border-radius: 3px; }
    button:hover { background: var(--vscode-button-hoverBackground); } button:disabled { opacity: .55; cursor: wait; }
    #remove-key { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
    #notice { min-height: 1.5em; color: var(--vscode-descriptionForeground); }
    #key-feedback { margin-top: 10px; color: var(--vscode-descriptionForeground); overflow-wrap: anywhere; }
    .priority-list { list-style: none; padding: 0; margin: 14px 0 0; display: grid; gap: 8px; }
    .priority-list li { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 12px; min-height: 48px; padding: 8px 10px 8px 14px; border: 1px solid var(--vscode-panel-border); border-radius: 6px; background: var(--vscode-editor-background); cursor: grab; }
    .priority-list li:active { cursor: grabbing; } .priority-list li.dragging { opacity: .5; } .priority-list li.drop-target { border-color: var(--vscode-focusBorder); box-shadow: 0 0 0 1px var(--vscode-focusBorder); }
    .priority-list li > span { min-width: 0; overflow-wrap: anywhere; } .priority-actions { display: flex; gap: 4px; }
    .move-button { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; padding: 0; border: 1px solid var(--vscode-panel-border); border-radius: 6px; color: var(--vscode-foreground); background: var(--vscode-button-secondaryBackground); cursor: pointer; }
    .move-button:hover:not(:disabled) { color: var(--vscode-button-foreground); background: var(--vscode-button-background); border-color: var(--vscode-button-background); }
    .move-button:focus-visible { outline: 2px solid var(--vscode-focusBorder); outline-offset: 2px; }
    .move-button:disabled { opacity: .35; cursor: default; }
    .move-button::before { content: ''; width: 8px; height: 8px; border-top: 2px solid currentColor; border-left: 2px solid currentColor; transform: translateY(2px) rotate(45deg); }
    .move-button.down::before { transform: translateY(-2px) rotate(225deg); }
    .status-list small { color: var(--vscode-descriptionForeground); } .switch { display: flex; align-items: center; gap: 8px; margin: 14px 0 6px; }
    footer { margin-top: 20px; font-size: .85rem; color: var(--vscode-descriptionForeground); }
  </style></head><body><main>
    <header class="hero"><h1>Free LLM Providers <small class="muted">v${escapeHtml(version)}</small></h1><p class="muted">Connect a provider or local Ollama, choose your models, and control where free models appear.</p></header>
    <div class="toolbar"><strong id="summary" aria-live="polite">Checking providers…</strong><button id="refresh" type="button">Refresh models</button></div>
    <section id="autocomplete-controls" class="card">
      <div class="section-heading"><h2><span class="section-number">01</span> Use free models</h2><p class="muted">Your main controls</p></div>
      <div class="control-grid"><div class="stack"><label for="autocomplete-model">Autocomplete model</label>
      <select id="autocomplete-model"><option value="">Choose a verified free model</option></select><span id="autocomplete-status" class="muted" role="status"></span>
      <label for="tool-model">Model for commit, review, explain and fix</label>
      <select id="tool-model"><option value="">Use Model priority</option></select><span id="tool-status" class="muted" role="status"></span></div>
      <div class="choice-list"><label class="switch"><input id="autocomplete-enabled" type="checkbox" /> Enable ghost-text suggestions</label>
      <span class="muted">Autocomplete always tries another free model if a request fails before a suggestion appears.</span>
      <label class="switch"><input id="show-copilot" type="checkbox" /> Show models in Copilot Chat and Agent</label>
      <label class="switch"><input id="no-training" type="checkbox" /> No training: skip providers that may train on your code</label>
      <span class="muted">Uses only Ollama, Z.AI, and OpenRouter with data collection denied, based on their published terms.</span></div></div>
      <p class="muted">No ghost text? With a code editor focused, run <strong>Free LLM: Diagnose Autocomplete</strong> from the Command Palette for a direct check. <button id="show-diagnostics" class="link-button" type="button">Open diagnostic log</button></p>
      <div class="subsection"><h2>Chat fallback</h2><label class="switch"><input id="fallback" type="checkbox" /> Automatically try another free model when a request fails</label>
      <p class="muted">On by default. Switching stops after text or a tool call appears. Only free models are selected; Gemini and Groq depend on your confirmation that the account is not billed.</p></div>
    </section>
    <div class="tabs" role="tablist" aria-label="Provider settings">
      <button id="tab-keys" role="tab" aria-selected="true" aria-controls="panel-keys" type="button">02 Connect providers</button>
      <button id="tab-order" role="tab" aria-selected="false" aria-controls="panel-order" type="button">03 Model priority</button>
    </div>
    <div id="notice" role="status" aria-live="polite"></div>
    <section id="panel-keys" role="tabpanel" aria-labelledby="tab-keys" class="card">
      <div class="section-heading"><div><h2>Connect a provider</h2><p class="muted">Open its key page and save a key here. Local Ollama needs no key; LLM7.io may work anonymously. Kilo Gateway needs no key and is off until you switch it on.</p></div></div>
      <div id="provider-grid" class="provider-grid">${providerCards}</div>
      <div class="key-editor"><div class="stack"><label for="provider">Selected provider</label><select id="provider">${providerOptions}</select>
      <span id="key-state" class="muted">Checking key…</span><span id="provider-note" class="muted"></span>
      <label for="key">API key</label></div>
      <div id="key-row" class="row"><input id="key" type="password" placeholder="Paste one provider API key" autocomplete="off" spellcheck="false" />
      <button id="save-key" type="button">Check and save key</button><button id="remove-key" class="secondary" type="button">Remove key</button></div>
      <div id="key-feedback" role="status" aria-live="polite"></div>
      <div id="selected-models" class="selected-models" aria-live="polite"></div></div>
      <details><summary>Advanced · Request timeout</summary><div class="stack"><label for="request-timeout">How long to wait when a provider sends nothing, in milliseconds.</label><div class="row"><input id="request-timeout" type="number" min="1000" max="300000" step="1000" value="60000" /><button id="save-timeout" type="button">Save timeout</button></div></div></details>
    </section>
    <section id="panel-order" role="tabpanel" aria-labelledby="tab-order" class="card" hidden>
      <h2>Model priority</h2><p class="muted">Drag to reorder, or use the arrow buttons. This is the fallback order when a request fails. It also picks the tools model when none is chosen.</p>
      <p><button type="button" id="benchmark-sort" class="secondary">Sort by benchmarks</button></p>
      <p class="muted">Replaces your order, using published coding scores rather than tests of your own work. Local models stay first, Groq goes after providers that accept larger requests, and Kilo goes last. Models without a score go to the end of their group.</p>
      <ol id="priority-list" class="priority-list"></ol>
    </section>
    <footer>Keys are stored in VS Code SecretStorage. Remote models must be priced as free; Gemini and Groq rely on your free-tier confirmation. Ollama models run locally without a provider fee. Open Chat → Manage Language Models to control picker visibility.</footer>
  </main><script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const byId = id => document.getElementById(id);
    const providerSelect = byId('provider'), keyInput = byId('key'), notice = byId('notice');
    const firstModel = byId('autocomplete-model'), autocompleteEnabled = byId('autocomplete-enabled');
    const fallback = byId('fallback'), showCopilot = byId('show-copilot'), priorityList = byId('priority-list');
    byId('benchmark-sort').addEventListener('click', () => vscode.postMessage({ type: 'benchmarkSort' }));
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
    byId('show-diagnostics').addEventListener('click', () => vscode.postMessage({ type: 'diagnostics' }));
    byId('save-key').addEventListener('click', () => {
      const key = keyInput.value.trim(); if (!key) { notice.textContent = 'Enter an API key first.'; keyInput.focus(); return; }
      byId('key-feedback').textContent = 'Checking provider models before saving…'; busy(true); vscode.postMessage({ type: 'save', provider: providerSelect.value, key });
    });
    byId('remove-key').addEventListener('click', () => { keyInput.value = ''; busy(true); vscode.postMessage({ type: 'remove', provider: providerSelect.value }); });
    for (const button of document.querySelectorAll('.choose-provider')) button.addEventListener('click', () => {
      providerSelect.value = button.dataset.provider; keyInput.value = ''; showProvider(); keyInput.focus();
    });
    for (const button of document.querySelectorAll('.open-key-page')) button.addEventListener('click', () => vscode.postMessage({ type: 'openKeyPage', provider: button.dataset.provider }));
    for (const input of document.querySelectorAll('.provider-switch')) input.addEventListener('change', () => vscode.postMessage({ type: 'enable', provider: input.dataset.provider, enabled: input.checked }));
    byId('save-timeout').addEventListener('click', () => {
      const value = Number(byId('request-timeout').value);
      if (!Number.isInteger(value) || value < 1000 || value > 300000) { notice.textContent = 'Timeout must be between 1,000 and 300,000 milliseconds.'; return; }
      vscode.postMessage({ type: 'timeout', value });
    });
    function showProvider() {
      const item = state?.providers.find(p => p.id === providerSelect.value); if (!item) return;
      byId('key-state').textContent = item.id === 'ollama' || item.optIn ? 'No API key needed' : item.hasKey ? 'API key saved' : (item.requiresKey ? 'API key required' : 'Key optional; anonymous access may work');
      byId('key-row').hidden = item.id === 'ollama' || item.optIn;
      keyInput.placeholder = item.hasKey ? '******** (saved; type to replace)' : 'Paste one provider API key';
      byId('provider-note').textContent = item.keyGuidance;
      const models = byId('selected-models'); models.replaceChildren();
      const heading = document.createElement('strong'); heading.textContent = item.models.length ? item.models.length + ' available model' + (item.models.length === 1 ? '' : 's') + ' from ' + item.label : 'No eligible models from ' + item.label;
      models.append(heading);
      if (item.models.length) { const list = document.createElement('ul'); for (const name of item.models) { const row = document.createElement('li'); row.textContent = name; list.append(row); } models.append(list); }
      for (const card of document.querySelectorAll('.provider-card')) card.classList.toggle('selected', card.dataset.provider === item.id);
    }
    providerSelect.addEventListener('change', () => { keyInput.value = ''; byId('key-feedback').textContent = ''; showProvider(); });
    function updateAutocomplete() { vscode.postMessage({ type: 'autocomplete', enabled: autocompleteEnabled.checked, modelId: firstModel.value }); }
    firstModel.addEventListener('change', updateAutocomplete);
    byId('tool-model').addEventListener('change', () => vscode.postMessage({ type: 'toolModel', modelId: byId('tool-model').value }));
    autocompleteEnabled.addEventListener('change', updateAutocomplete);
    fallback.addEventListener('change', () => vscode.postMessage({ type: 'fallback', enabled: fallback.checked }));
    byId('no-training').addEventListener('change', () => vscode.postMessage({ type: 'noTraining', enabled: byId('no-training').checked }));
    showCopilot.addEventListener('change', () => vscode.postMessage({ type: 'copilot', enabled: showCopilot.checked }));
    function submitOrder(order) {
      if (!state || order.length < 2) return;
      const lookup = new Map(state.autocompleteModels.map(model => [model.id, model]));
      state.autocompleteModels = order.map(id => lookup.get(id)).filter(Boolean);
      renderPriority(state.autocompleteModels);
      notice.textContent = 'Saving model order…';
      vscode.postMessage({ type: 'priority', order });
    }
    function renderPriority(models) {
      priorityList.replaceChildren();
      models.forEach((item, index) => {
        const row = document.createElement('li'), name = document.createElement('span');
        row.draggable = true; row.dataset.modelId = item.id; row.title = 'Drag to reorder';
        name.textContent = (index + 1) + '. ' + item.name + ' (' + item.provider + ')' + (item.skipped ? ' - skipped: may train' : '');
        const actions = document.createElement('div'), up = document.createElement('button'), down = document.createElement('button');
        actions.className = 'priority-actions'; up.className = 'move-button up'; down.className = 'move-button down';
        up.type = down.type = 'button';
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
        actions.append(up, down); row.append(name, actions); priorityList.append(row);
      });
      if (models.length < 2) { const row = document.createElement('li'); row.textContent = models.length ? 'Add another verified free model to set fallback priority.' : 'No verified free models are available to order.'; priorityList.append(row); }
    }
    window.addEventListener('message', event => {
      const message = event.data;
      if (message.type === 'notice') { notice.textContent = message.text; if (message.scope === 'key') byId('key-feedback').textContent = message.text; busy(false); return; }
      if (message.type === 'keySaved') { if (providerSelect.value === message.provider) keyInput.value = ''; return; }
      if (message.type === 'loading') { if (message.scope !== 'key') byId('summary').textContent = 'Checking live provider catalogs…'; busy(true); return; }
      if (message.type !== 'state') return;
      state = message;
      byId('request-timeout').value = String(message.timeoutMs);
      byId('summary').textContent = message.total + ' free or local model' + (message.total === 1 ? '' : 's') + ' available';
      showProvider();
      for (const item of message.providers) {
        const card = [...document.querySelectorAll('.provider-card')].find(card => card.dataset.provider === item.id);
        if (!card) continue;
        const toggle = card.querySelector('.provider-switch'); if (toggle) toggle.checked = item.enabled;
        card.querySelector('.provider-badge').textContent = item.id === 'ollama' ? 'Local · no key' : item.optIn ? (item.enabled ? 'On' : 'Off') : item.hasKey ? 'Key saved' : (item.requiresKey ? 'Key needed' : 'Key optional');
        card.querySelector('.provider-detail').textContent = item.status + ' ' + item.note;
      }
      firstModel.replaceChildren();
      const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = 'Choose a verified free model'; firstModel.append(placeholder);
      for (const item of message.autocompleteModels) {
        const option = document.createElement('option'); option.value = item.id; option.textContent = item.name + ' (' + item.provider + ')' + (item.skipped ? ' - skipped: may train' : ''); option.disabled = item.skipped; firstModel.append(option);
      }
      if (message.autocompleteModel && !message.autocompleteModelAvailable) {
        const unavailable = document.createElement('option'); unavailable.value = message.autocompleteModel; unavailable.textContent = message.autocompleteModel + ' (temporarily unavailable)'; firstModel.append(unavailable);
      }
      firstModel.value = message.autocompleteModel; autocompleteEnabled.checked = message.autocompleteEnabled;
      byId('autocomplete-status').textContent = message.autocompleteModels.some(model => model.id === message.autocompleteModel && model.skipped) ? 'No training mode skips this model. Choose another or turn the mode off.' : message.autocompleteModel && !message.autocompleteModelAvailable ? 'Selected model is unavailable right now. Autocomplete will resume when it is verified free again.' : (message.autocompleteEnabled && !message.autocompleteModel ? 'Enabled. Choose an autocomplete model to receive suggestions.' : '');
      const toolSelect = byId('tool-model'); toolSelect.replaceChildren();
      const automatic = document.createElement('option'); automatic.value = ''; automatic.textContent = 'Use Model priority'; toolSelect.append(automatic);
      for (const item of message.autocompleteModels) {
        const option = document.createElement('option'); option.value = item.id; option.textContent = item.name + ' (' + item.provider + ')' + (item.skipped ? ' - skipped: may train' : ''); option.disabled = item.skipped; toolSelect.append(option);
      }
      const chosenTool = message.autocompleteModels.find(model => model.id === message.toolModel);
      if (message.toolModel && !chosenTool) { const gone = document.createElement('option'); gone.value = message.toolModel; gone.textContent = message.toolModel + ' (temporarily unavailable)'; toolSelect.append(gone); }
      toolSelect.value = message.toolModel;
      byId('tool-status').textContent = !message.toolModel || (chosenTool && !chosenTool.skipped) ? '' : message.toolModel.startsWith('ollama:') ? 'This local model cannot be used right now, so the tools will not run.' : 'This model cannot be used right now. The tools follow Model priority instead.';
      fallback.checked = message.fallbackEnabled; showCopilot.checked = message.showInCopilot; byId('no-training').checked = message.noTraining;
      renderPriority(message.autocompleteModels);
      if (notice.textContent === 'Saving model order…') notice.textContent = 'Model order saved.';
      busy(false);
    });
    vscode.postMessage({ type: 'ready' });
  </script></body></html>`;
}
