import * as vscode from 'vscode';
import type { FreeLanguageModelProvider } from '../copilot/languageModelProvider';
import type { ProviderRegistry } from '../providers/providerRegistry';
import type { ProviderId } from '../types';

type Node = { provider: ProviderId } | { name: string; until: number };

export function timeLeft(until: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.ceil((until - now) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

// Shows what is already known. Opening it does not contact any provider.
export function registerStatusView(context: vscode.ExtensionContext, registry: ProviderRegistry, models: FreeLanguageModelProvider): void {
  const change = new vscode.EventEmitter<void>();
  const cooling = (id: ProviderId) => models.cooldowns().filter(item => item.model.provider === id);
  const data: vscode.TreeDataProvider<Node> = {
    onDidChangeTreeData: change.event,
    getChildren: node => !node ? registry.adapters.map(adapter => ({ provider: adapter.id }))
      : 'provider' in node ? cooling(node.provider).map(item => ({ name: item.model.name, until: item.until })) : [],
    getTreeItem: node => {
      if (!('provider' in node)) {
        const item = new vscode.TreeItem(node.name);
        item.description = `back in ${timeLeft(node.until)}`;
        item.iconPath = new vscode.ThemeIcon('clock');
        return item;
      }
      const waiting = cooling(node.provider).length;
      const item = new vscode.TreeItem(registry.get(node.provider).label, waiting ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None);
      const status = models.statuses()[node.provider] ?? 'Checking…';
      item.description = waiting ? `${waiting} cooling down · ${status}` : status;
      item.tooltip = item.description;
      item.iconPath = new vscode.ThemeIcon(waiting ? 'clock' : models.list().some(model => model.provider === node.provider) ? 'check' : 'circle-slash');
      return item;
    }
  };
  const view = vscode.window.createTreeView('freeLlm.status', { treeDataProvider: data });
  // Count down only while the view is open, and redraw once more when the last cooldown ends.
  let counting = false;
  const timer = setInterval(() => {
    const active = models.cooldowns().length > 0;
    if (view.visible && (active || counting)) change.fire();
    counting = active;
  }, 1000);
  context.subscriptions.push(view, change, models.onDidChangeStatus(() => change.fire()),
    vscode.commands.registerCommand('freeLlm.showProviderStatus', () => vscode.commands.executeCommand('freeLlm.status.focus')),
    { dispose: () => clearInterval(timer) });
}
