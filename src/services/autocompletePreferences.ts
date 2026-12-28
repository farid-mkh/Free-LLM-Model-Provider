import * as vscode from 'vscode';

// Keep UI choices in extension-owned persistent state. Existing settings are read once as a migration fallback.
export class AutocompletePreferences {
  private readonly listeners = new Set<() => void>();
  constructor(private readonly state: vscode.Memento) {}
  onDidChange(listener: () => void): vscode.Disposable {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }
  enabled(): boolean {
    return this.state.get<boolean>('autocomplete.enabled') ?? vscode.workspace.getConfiguration('freeLlm').get<boolean>('autocompleteEnabled', false);
  }
  model(): string {
    return this.state.get<string>('autocomplete.model') ?? vscode.workspace.getConfiguration('freeLlm').get<string>('autocompleteModel', '');
  }
  /** Model for the commit, review, explain and fix tools. Empty means follow Model priority. */
  toolModel(): string { return this.state.get<string>('tools.model') ?? ''; }
  async setToolModel(value: string): Promise<void> { await this.state.update('tools.model', value); }
  async setEnabled(value: boolean): Promise<void> { await this.state.update('autocomplete.enabled', value); this.listeners.forEach(listener => listener()); }
  async setModel(value: string): Promise<void> { await this.state.update('autocomplete.model', value); this.listeners.forEach(listener => listener()); }
}
