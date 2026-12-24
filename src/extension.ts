import * as vscode from 'vscode';
import { ProviderRegistry } from './providers/providerRegistry';
import { CredentialManager } from './services/credentialManager';
import { FreeLanguageModelProvider } from './copilot/languageModelProvider';
import { testModel } from './services/modelHealthCheck';
import { ProviderError } from './types';
import { ProviderPanel } from './ui/providerPanel';
import { FreeInlineCompletionProvider } from './autocomplete/inlineCompletionProvider';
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
  statusBar.tooltip = 'Open Free LLM provider setup, API keys, and model order';
  const updateCount = () => { statusBar.text = `$(sparkle) Free LLM Providers (${provider.list().length})`; };
  updateCount(); statusBar.show();
  context.subscriptions.push(provider, panel, statusBar, provider.onDidChangeLanguageModelChatInformation(updateCount), vscode.lm.registerLanguageModelChatProvider('free-llm', provider), vscode.languages.registerInlineCompletionItemProvider({ scheme: 'file' }, new FreeInlineCompletionProvider(provider, autocompletePreferences)));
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
