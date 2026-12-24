import * as vscode from 'vscode';
import { ProviderRegistry } from './providers/providerRegistry';
import { CredentialManager } from './services/credentialManager';
import { FreeLanguageModelProvider } from './copilot/languageModelProvider';
import { testModel } from './services/modelHealthCheck';
import { ProviderError } from './types';
import { ProviderPanel } from './ui/providerPanel';
import { FreeInlineCompletionProvider, type SuggestionActivity } from './autocomplete/inlineCompletionProvider';
import { AutocompletePreferences } from './services/autocompletePreferences';
import { TimeoutPreferences } from './services/timeoutPreferences';

export async function activate(context: vscode.ExtensionContext) {
  const registry = new ProviderRegistry(), credentials = new CredentialManager(context.secrets);
  const timeoutPreferences = new TimeoutPreferences(context.globalState);
  const timeout = () => timeoutPreferences.value();
  const provider = new FreeLanguageModelProvider(registry, credentials, timeout, () => vscode.workspace.getConfiguration('freeLlm').get<boolean>('automaticFallback', true), () => vscode.workspace.getConfiguration('freeLlm').get<string[]>('modelPriority', []), () => vscode.workspace.getConfiguration('freeLlm').get<boolean>('showInCopilot', true));
  const autocompletePreferences = new AutocompletePreferences(context.globalState);
  const panel = new ProviderPanel(registry, credentials, provider, autocompletePreferences, timeoutPreferences, String(context.extension.packageJSON.version));
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1000);
  statusBar.command = 'freeLlm.openProviders';
  let activity: SuggestionActivity = 'idle', activityModel = '', resetTimer: ReturnType<typeof setTimeout> | undefined;
  const renderStatus = () => {
    const count = provider.list().length;
    const openHint = `Click to open provider setup. ${count} free or local model${count === 1 ? '' : 's'} available.`;
    if (!autocompletePreferences.enabled()) { statusBar.text = '$(circle-slash) Free LLM'; statusBar.tooltip = `Inline autocomplete is off. ${openHint}`; return; }
    const selected = provider.getModelInformation(autocompletePreferences.model());
    if (!selected) { statusBar.text = '$(warning) Free LLM'; statusBar.tooltip = `Inline autocomplete is on, but the selected model is unavailable. Refresh models or choose another. ${openHint}`; return; }
    const descriptions: Record<SuggestionActivity, string> = {
      idle: `Autocomplete ready with ${selected.name}. Suggestions start after a typing pause.`,
      requesting: `Generating an inline suggestion with ${activityModel || selected.name}…`,
      suggested: `Inline suggestion ready from ${activityModel || selected.name}.`,
      failed: `Inline suggestion request failed for ${activityModel || selected.name}. Open the panel to check provider status.`
    };
    const icons: Record<SuggestionActivity, string> = { idle: 'sparkle', requesting: 'sync~spin', suggested: 'check', failed: 'warning' };
    statusBar.text = `$(${icons[activity]}) Free LLM`;
    statusBar.tooltip = `${descriptions[activity]} ${openHint}`;
  };
  const onActivity = (next: SuggestionActivity, modelName: string) => {
    if (resetTimer) clearTimeout(resetTimer);
    activity = next; activityModel = modelName; renderStatus();
    if (next === 'suggested' || next === 'failed') resetTimer = setTimeout(() => { activity = 'idle'; renderStatus(); }, next === 'failed' ? 4000 : 2500);
  };
  const inlineProvider = new FreeInlineCompletionProvider(provider, autocompletePreferences, onActivity);
  renderStatus(); statusBar.show();
  context.subscriptions.push(provider, panel, statusBar, { dispose: () => { if (resetTimer) clearTimeout(resetTimer); } }, autocompletePreferences.onDidChange(renderStatus), provider.onDidChangeLanguageModelChatInformation(renderStatus), vscode.lm.registerLanguageModelChatProvider('free-llm', provider), vscode.languages.registerInlineCompletionItemProvider({ scheme: 'file' }, inlineProvider));
  context.subscriptions.push(
    vscode.commands.registerCommand('freeLlm.openProviders', () => panel.show()),
    vscode.commands.registerCommand('freeLlm.configureProvider', () => panel.show()),
    vscode.commands.registerCommand('freeLlm.manageApiKeys', () => panel.show()),
    vscode.commands.registerCommand('freeLlm.showProviderStatus', () => panel.show()),
    vscode.commands.registerCommand('freeLlm.refreshModels', async () => {
      const status = await provider.refresh();
      const failures = Object.entries(status).filter(([, value]) => !value.includes('verified free models') && !value.includes('local models ready')).map(([id, value]) => `${id}: ${value}`);
      vscode.window.showInformationMessage(`Free LLM: ${provider.list().length} verified models.${failures.length ? ` ${failures.join('; ')}` : ''}`);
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
  void provider.refresh().then(status => {
    if (provider.list().length === 0) {
      const details = Object.entries(status).filter(([, value]) => !value.includes('verified free models')).map(([id, value]) => `${id}: ${value}`).join('; ');
      vscode.window.showWarningMessage(`Free LLM: no verified free models available. ${details || 'Open Free LLM Providers for details.'}`);
    }
  });
}
export function deactivate() {}
