import * as vscode from 'vscode';
import type { FreeLanguageModelProvider, TokenTotal } from '../copilot/languageModelProvider';
import type { ProviderRegistry } from '../providers/providerRegistry';
import type { ProviderId } from '../types';

type Node = { provider: ProviderId } | { name: string; until?: number; total?: TokenTotal };

const short = (value: number) => value < 1000 ? String(value) : `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}k`;

export function usageText(total: TokenTotal): string {
  const mark = total.estimated ? '~' : '';
  return `${total.requests} request${total.requests === 1 ? '' : 's'} · ${mark}${short(total.input)} in · ${mark}${short(total.output)} out`;
}

export function timeLeft(until: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.ceil((until - now) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

// Shows what is already known. Opening it does not contact any provider.
export function registerStatusView(context: vscode.ExtensionContext, registry: ProviderRegistry, models: FreeLanguageModelProvider): void {
  const change = new vscode.EventEmitter<void>();
  const cooling = (id: ProviderId) => models.cooldowns().filter(item => item.model.provider === id);
  // One row per model, whether it is cooling down, has been used, or both.
  const rows = (id: ProviderId) => {
    const found = new Map<string, { name: string; until?: number; total?: TokenTotal }>();
    for (const total of models.tokenTotals()) if (total.model.provider === id) found.set(total.model.id, { name: total.model.name, total });
    for (const item of cooling(id)) found.set(item.model.id, { ...found.get(item.model.id), name: item.model.name, until: item.until });
    return [...found.values()];
  };
  const data: vscode.TreeDataProvider<Node> = {
    onDidChangeTreeData: change.event,
    getChildren: node => !node ? registry.adapters.map(adapter => ({ provider: adapter.id }))
      : 'provider' in node ? rows(node.provider) : [],
    getTreeItem: node => {
      if (!('provider' in node)) {
        const item = new vscode.TreeItem(node.name);
        const waits = node.until !== undefined && node.until > Date.now();
        item.description = [waits ? `back in ${timeLeft(node.until!)}` : '', node.total ? usageText(node.total) : ''].filter(Boolean).join(' · ');
        item.iconPath = new vscode.ThemeIcon(waits ? 'clock' : 'symbol-number');
        if (node.total) {
          const { bySource, last } = node.total, parts = last.breakdown;
          item.tooltip = `Since VS Code started: ${bySource.chat} chat, ${bySource.autocomplete} autocomplete, ${bySource.tool} tool requests. ~ means estimated.\nLast request input (estimated): tool definitions ${short(parts.toolDefinitions)}, tool results ${short(parts.toolResults)}, messages ${short(parts.messages)}.`;
        }
        return item;
      }
      const waiting = cooling(node.provider).length;
      const item = new vscode.TreeItem(registry.get(node.provider).label, waiting ? vscode.TreeItemCollapsibleState.Expanded : rows(node.provider).length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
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
  context.subscriptions.push(view, change, models.onDidChangeStatus(() => change.fire()), models.onDidUseTokens(() => change.fire()),
    vscode.commands.registerCommand('freeLlm.showProviderStatus', () => vscode.commands.executeCommand('freeLlm.status.focus')),
    { dispose: () => clearInterval(timer) });
}
