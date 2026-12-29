import * as vscode from 'vscode';
import { ProviderRegistry } from './providers/providerRegistry';
import { CredentialManager } from './services/credentialManager';
import { FreeLanguageModelProvider } from './copilot/languageModelProvider';
import { testModel } from './services/modelHealthCheck';
import { ProviderError } from './types';
import { ProviderPanel } from './ui/providerPanel';
import { FreeInlineCompletionProvider, type SuggestionActivity, type SuggestionDiagnostic } from './autocomplete/inlineCompletionProvider';
import { AutocompletePreferences } from './services/autocompletePreferences';
import { TimeoutPreferences } from './services/timeoutPreferences';
import { StatusMenu } from './ui/statusMenu';
import { registerAssistant } from './tools/assistant';
import { registerStatusView } from './ui/statusView';

export async function activate(context: vscode.ExtensionContext) {
  const noTraining = () => vscode.workspace.getConfiguration('freeLlm').get<boolean>('noTraining', false);
  const registry = new ProviderRegistry(id => context.globalState.get<boolean>(`${id}.freeTierConfirmed`) === true, id => context.globalState.get<boolean>(`provider.${id}.enabled`) === true, noTraining), credentials = new CredentialManager(context.secrets);
  const timeoutPreferences = new TimeoutPreferences(context.globalState);
  const timeout = () => timeoutPreferences.value();
  const provider = new FreeLanguageModelProvider(registry, credentials, timeout, () => vscode.workspace.getConfiguration('freeLlm').get<boolean>('automaticFallback', true), () => vscode.workspace.getConfiguration('freeLlm').get<string[]>('modelPriority', []), () => vscode.workspace.getConfiguration('freeLlm').get<boolean>('showInCopilot', true), noTraining);
  const autocompletePreferences = new AutocompletePreferences(context.globalState);
  const panel = new ProviderPanel(registry, credentials, provider, autocompletePreferences, timeoutPreferences, String(context.extension.packageJSON.version), context.globalState);
  const diagnostics = vscode.window.createOutputChannel('Free LLM Model Provider');
  const log = (message: string) => diagnostics.appendLine(`[${new Date().toISOString()}] ${message.replace(/[\r\n]/g, ' ').slice(0, 500)}`);
  const logSuggestion = (source: string) => (event: SuggestionDiagnostic) => {
    log(`${source} #${event.requestId} ${event.result} model=${event.modelId} duration=${event.durationMs}ms${event.detail ? ` reason=${event.detail}` : ''}`);
  };
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1000);
  const statusMenu = new StatusMenu(autocompletePreferences, provider, () => panel.show(), () => panel.updateState(), () => diagnostics.show(true));
  statusBar.command = 'freeLlm.openStatusMenu';
  let activity: SuggestionActivity = 'idle', activityModel = '', activityDetail = '', resetTimer: ReturnType<typeof setTimeout> | undefined, waitingTimer: ReturnType<typeof setTimeout> | undefined, triggerTimer: ReturnType<typeof setTimeout> | undefined;
  const inlineSuggestionsEnabled = () => vscode.workspace.getConfiguration('editor', vscode.window.activeTextEditor?.document.uri).get<boolean>('inlineSuggest.enabled', true);
  const renderStatus = () => {
    const count = provider.list().length;
    const openHint = `Click for quick controls. ${count} free or local model${count === 1 ? '' : 's'} available.`;
    if (!autocompletePreferences.enabled()) { statusBar.text = '$(circle-slash) Free LLM: off'; statusBar.tooltip = `Inline autocomplete is off. ${openHint}`; return; }
    if (!inlineSuggestionsEnabled()) { statusBar.text = '$(warning) Free LLM: VS Code off'; statusBar.tooltip = `VS Code inline suggestions are disabled. Enable editor.inlineSuggest.enabled. ${openHint}`; return; }
    const selected = provider.getModelInformation(autocompletePreferences.model());
    if (!selected && provider.skipped(autocompletePreferences.model())) { statusBar.text = '$(warning) Free LLM: model skipped'; statusBar.tooltip = `No training mode skips the selected autocomplete model. Choose another or turn the mode off. ${openHint}`; return; }
    if (!selected) { statusBar.text = '$(warning) Free LLM: choose model'; statusBar.tooltip = `Inline autocomplete is on, but the selected model is unavailable. Refresh models or choose another. ${openHint}`; return; }
    const descriptions: Record<SuggestionActivity, string> = {
      idle: `Autocomplete ready with ${selected.name}. Suggestions start after a typing pause.`,
      waiting: `Typing detected. Waiting for VS Code to request a suggestion from ${selected.name}…`,
      blocked: activityDetail || `VS Code did not request an inline suggestion after this edit. Run Free LLM: Diagnose Autocomplete.`,
      requesting: `Generating an inline suggestion with ${activityModel || selected.name}…`,
      suggested: `Inline suggestion ready from ${activityModel || selected.name}.`,
      failed: `Inline suggestion failed for ${activityModel || selected.name}: ${activityDetail || 'Provider request failed.'} Run Free LLM: Show Diagnostics for request history.`,
      empty: `No inline suggestion from ${activityModel || selected.name}: ${activityDetail || 'No usable completion was returned.'}`
    };
    const icons: Record<SuggestionActivity, string> = { idle: 'sparkle', waiting: 'clock', blocked: 'warning', requesting: 'sync~spin', suggested: 'check', failed: 'warning', empty: 'dash' };
    const labels: Record<SuggestionActivity, string> = { idle: 'ready', waiting: 'waiting', blocked: 'no request', requesting: 'generating', suggested: 'suggested', failed: 'failed', empty: 'no suggestion' };
    statusBar.text = `$(${icons[activity]}) Free LLM: ${labels[activity]}`;
    statusBar.tooltip = `${descriptions[activity]} ${openHint}`;
  };
  const onActivity = (next: SuggestionActivity, modelName: string, detail?: string) => {
    if (next === 'idle' && activity === 'waiting') return;
    if (resetTimer) clearTimeout(resetTimer);
    if (waitingTimer) clearTimeout(waitingTimer);
    if (triggerTimer) clearTimeout(triggerTimer);
    activity = next; activityModel = modelName; activityDetail = detail ?? ''; renderStatus();
    if (next === 'suggested' || next === 'empty') resetTimer = setTimeout(() => { activity = 'idle'; activityDetail = ''; renderStatus(); }, next === 'empty' ? 4000 : 2500);
  };
  const inlineProvider = new FreeInlineCompletionProvider(provider, autocompletePreferences, onActivity, logSuggestion('autocomplete'));
  const onTextChange = (event: vscode.TextDocumentChangeEvent) => {
    if (!event.contentChanges.length || event.document !== vscode.window.activeTextEditor?.document || !['file', 'untitled'].includes(event.document.uri.scheme)) return;
    if (waitingTimer) clearTimeout(waitingTimer);
    if (triggerTimer) clearTimeout(triggerTimer);
    if (resetTimer) clearTimeout(resetTimer);
    activity = 'waiting'; activityDetail = ''; renderStatus();
    const version = event.document.version;
    // Wait out the request delay first, or the recovery trigger would skip it.
    const delay = vscode.workspace.getConfiguration('freeLlm').get<number>('autocompleteDebounceMs', 300);
    triggerTimer = setTimeout(() => {
      if (activity !== 'waiting' || !autocompletePreferences.enabled() || !inlineSuggestionsEnabled() || !provider.getModelInformation(autocompletePreferences.model())) return;
      if (vscode.window.activeTextEditor?.document !== event.document || event.document.version !== version) return;
      log('autocomplete recovery trigger requested from VS Code');
      void Promise.resolve(vscode.commands.executeCommand('editor.action.inlineSuggest.trigger')).catch(() => {
        log('autocomplete recovery trigger failed in VS Code');
        if (activity === 'waiting') { activity = 'blocked'; activityDetail = 'VS Code could not trigger inline suggestions. Run Free LLM: Diagnose Autocomplete.'; renderStatus(); }
      });
    }, 650 + delay);
    waitingTimer = setTimeout(() => { if (activity === 'waiting') { activity = 'blocked'; log('autocomplete provider was not called after an edit'); renderStatus(); } }, 2200 + delay);
  };
  renderStatus(); statusBar.show();
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => { if (event.affectsConfiguration('freeLlm.noTraining')) provider.notifyChatVisibilityChanged(); }));
  context.subscriptions.push(provider, panel, statusMenu, statusBar, diagnostics, { dispose: () => { if (resetTimer) clearTimeout(resetTimer); if (waitingTimer) clearTimeout(waitingTimer); if (triggerTimer) clearTimeout(triggerTimer); } }, autocompletePreferences.onDidChange(() => { if (waitingTimer) clearTimeout(waitingTimer); if (triggerTimer) clearTimeout(triggerTimer); activity = 'idle'; activityDetail = ''; renderStatus(); }), provider.onDidChangeLanguageModelChatInformation(renderStatus), vscode.workspace.onDidChangeConfiguration(renderStatus), vscode.window.onDidChangeActiveTextEditor(() => { if (waitingTimer) clearTimeout(waitingTimer); if (triggerTimer) clearTimeout(triggerTimer); activity = 'idle'; renderStatus(); }), vscode.workspace.onDidChangeTextDocument(onTextChange), vscode.lm.registerLanguageModelChatProvider('free-llm', provider), vscode.languages.registerInlineCompletionItemProvider([{ scheme: 'file' }, { scheme: 'untitled' }], inlineProvider));
  context.subscriptions.push(
    vscode.commands.registerCommand('freeLlm.openStatusMenu', () => statusMenu.show()),
    vscode.commands.registerCommand('freeLlm.showDiagnostics', () => diagnostics.show(true)),
    vscode.commands.registerCommand('freeLlm.diagnoseAutocomplete', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || !['file', 'untitled'].includes(editor.document.uri.scheme)) { vscode.window.showWarningMessage('Free LLM: open a code file in the editor first.'); return; }
      if (!autocompletePreferences.enabled()) { vscode.window.showWarningMessage('Free LLM: enable ghost-text suggestions in the provider panel first.'); return; }
      if (!inlineSuggestionsEnabled()) { vscode.window.showWarningMessage('Free LLM: enable editor.inlineSuggest.enabled in VS Code settings.'); return; }
      if (!provider.getModelInformation(autocompletePreferences.model())) { vscode.window.showWarningMessage('Free LLM: choose an available autocomplete model in the provider panel, then refresh models.'); return; }
      let outcome: SuggestionActivity = 'idle', detail = '';
      const probe = new FreeInlineCompletionProvider(provider, autocompletePreferences, (next, _name, reason) => { outcome = next; detail = reason ?? ''; onActivity(next, _name, reason); }, logSuggestion('diagnostic probe'));
      const source = new vscode.CancellationTokenSource();
      let result: vscode.InlineCompletionItem[];
      try { result = await probe.provideInlineCompletionItems(editor.document, editor.selection.active, { triggerKind: vscode.InlineCompletionTriggerKind.Invoke, selectedCompletionInfo: undefined }, source.token); }
      finally { source.dispose(); }
      if (result.length) vscode.window.showInformationMessage(`Free LLM: the selected model generated a suggestion (${String(result[0].insertText).length} characters). Automatic display depends on VS Code inline suggestions and editor context.`);
      else vscode.window.showWarningMessage(`Free LLM: no suggestion generated. ${detail || (outcome === 'idle' ? 'The request did not start; check the selected model and file.' : 'Try another verified model or check provider status.')}`);
    }),
    vscode.commands.registerCommand('freeLlm.triggerAutocomplete', async () => {
      if (!autocompletePreferences.enabled()) { vscode.window.showWarningMessage('Free LLM: enable ghost-text suggestions in the provider panel first.'); return; }
      if (!inlineSuggestionsEnabled()) { vscode.window.showWarningMessage('Free LLM: enable editor.inlineSuggest.enabled in VS Code settings.'); return; }
      if (!provider.getModelInformation(autocompletePreferences.model())) { vscode.window.showWarningMessage('Free LLM: choose an available autocomplete model in the provider panel.'); return; }
      if (!vscode.window.activeTextEditor) { vscode.window.showWarningMessage('Free LLM: focus a code editor first.'); return; }
      await vscode.commands.executeCommand('editor.action.inlineSuggest.trigger');
    }),
    vscode.commands.registerCommand('freeLlm.openProviders', () => panel.show()),
    vscode.commands.registerCommand('freeLlm.configureProvider', () => panel.show()),
    vscode.commands.registerCommand('freeLlm.manageApiKeys', () => panel.show()),
    vscode.commands.registerCommand('freeLlm.refreshModels', async () => {
      const status = await provider.refresh();
      const failures = Object.entries(status).filter(([, value]) => value !== 'Off' && !/(verified free models|free-tier models)/.test(value) && !value.includes('local models ready')).map(([id, value]) => `${id}: ${value}`);
      vscode.window.showInformationMessage(`Free LLM: ${provider.list().length} free or local models.${failures.length ? ` ${failures.join('; ')}` : ''}`);
    }),
    vscode.commands.registerCommand('freeLlm.testModel', async () => {
      const picked = await vscode.window.showQuickPick(provider.list().map(m => ({ label: m.name, description: m.detail, model: m })), { title: 'Test free model' });
      if (!picked) return;
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeout());
      try { const output = await testModel(registry.get(picked.model.provider), picked.model, await credentials.get(picked.model.provider), controller.signal); vscode.window.showInformationMessage(`${picked.label}: ${output.slice(0, 100)}`); }
      catch (error) { vscode.window.showErrorMessage(error instanceof ProviderError ? `${error.kind}: ${error.message}${error.retryAfter ? ` Retry after ${error.retryAfter}s.` : ''}` : 'Model test failed.'); }
      finally { clearTimeout(timer); }
    })
  );
  registerAssistant(context, provider, () => [autocompletePreferences.toolModel(), ...vscode.workspace.getConfiguration('freeLlm').get<string[]>('modelPriority', [])].filter(Boolean));
  registerStatusView(context, registry, provider);
  context.subscriptions.push(provider.onDidFailAttempt(log));
  context.subscriptions.push(provider.onDidUseTokens(({ model, source, input, output, estimated, breakdown }) => {
    log(`tokens ${source} model=${model.id} in=${input} out=${output} ${estimated ? 'estimated' : 'reported'} (estimated input: tool-definitions=${breakdown.toolDefinitions} tool-results=${breakdown.toolResults} messages=${breakdown.messages})`);
  }));
  void provider.refresh().then(status => {
    if (provider.list().length === 0) {
      const details = Object.entries(status).filter(([, value]) => value !== 'Off' && !/(verified free models|free-tier models)/.test(value)).map(([id, value]) => `${id}: ${value}`).join('; ');
      vscode.window.showWarningMessage(`Free LLM: no verified free models available. ${details || 'Open Free LLM Providers for details.'}`);
    }
  });
}
export function deactivate() {}
