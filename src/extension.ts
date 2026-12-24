import * as vscode from 'vscode';
import { ProviderRegistry } from './providers/providerRegistry';
import { CredentialManager } from './services/credentialManager';
import { FreeLanguageModelProvider } from './copilot/languageModelProvider';
import { testModel } from './services/modelHealthCheck';
import { ProviderError, type ProviderId } from './types';

export async function activate(context: vscode.ExtensionContext) {
  const registry = new ProviderRegistry(), credentials = new CredentialManager(context.secrets);
  const timeout = () => vscode.workspace.getConfiguration('freeLlm').get<number>('requestTimeoutMs', 60000);
  const provider = new FreeLanguageModelProvider(registry, credentials, timeout);
  context.subscriptions.push(provider, vscode.lm.registerLanguageModelChatProvider('free-llm', provider));
  const pickProvider = async () => {
    const picked = await vscode.window.showQuickPick(registry.adapters.map(p => ({ label: p.label, description: p.status, id: p.id })), { title: 'Free LLM provider' });
    return picked?.id as ProviderId | undefined;
  };
  const configure = async () => {
    const id = await pickProvider(); if (!id) return;
    const adapter = registry.get(id);
    if (!adapter.requiresKey) {
      const choice = await vscode.window.showQuickPick(['Use without a key', 'Set an API key'], { title: adapter.label });
      if (!choice) return;
      if (choice === 'Use without a key') { await credentials.remove(id); await provider.refresh(); return; }
    }
    const value = await vscode.window.showInputBox({ title: `${adapter.label} API key`, password: true, ignoreFocusOut: true, prompt: 'Stored in VS Code SecretStorage. Provider quotas and terms apply.' });
    if (!value) return;
    await credentials.set(id, value.trim()); await provider.refresh();
    vscode.window.showInformationMessage(`${adapter.label} key stored securely. Models refreshed.`);
  };
  const manage = async () => {
    const id = await pickProvider(); if (!id) return;
    const action = await vscode.window.showQuickPick(['Set or update key', 'Remove key'], { title: registry.get(id).label });
    if (action === 'Set or update key') {
      const value = await vscode.window.showInputBox({ title: `${registry.get(id).label} API key`, password: true, ignoreFocusOut: true });
      if (value) { await credentials.set(id, value.trim()); await provider.refresh(); }
    } else if (action === 'Remove key') { await credentials.remove(id); await provider.refresh(); }
  };
  context.subscriptions.push(
    vscode.commands.registerCommand('freeLlm.configureProvider', configure),
    vscode.commands.registerCommand('freeLlm.manageApiKeys', manage),
    vscode.commands.registerCommand('freeLlm.refreshModels', async () => { const status = await provider.refresh(); vscode.window.showInformationMessage(`Free LLM: ${provider.list().length} verified models. ${Object.entries(status).filter(([,v]) => v.includes('error')).map(([k,v]) => `${k}: ${v}`).join('; ')}`); }),
    vscode.commands.registerCommand('freeLlm.showProviderStatus', async () => {
      const status = await provider.refresh();
      const channel = vscode.window.createOutputChannel('Free LLM Provider Status');
      for (const adapter of registry.adapters) channel.appendLine(`${adapter.label}: ${status[adapter.id]}. ${adapter.status}`);
      channel.show();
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
  void provider.refresh();
}
export function deactivate() {}
