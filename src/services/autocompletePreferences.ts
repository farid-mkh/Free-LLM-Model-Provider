import * as vscode from 'vscode';

// Keep UI choices in extension-owned persistent state. Existing settings are read once as a migration fallback.
export class AutocompletePreferences {
  constructor(private readonly state: vscode.Memento) {}
  enabled(): boolean {
    return this.state.get<boolean>('autocomplete.enabled') ?? vscode.workspace.getConfiguration('freeLlm').get<boolean>('autocompleteEnabled', false);
  }
  model(): string {
    return this.state.get<string>('autocomplete.model') ?? vscode.workspace.getConfiguration('freeLlm').get<string>('autocompleteModel', '');
  }
  async setEnabled(value: boolean): Promise<void> { await this.state.update('autocomplete.enabled', value); }
  async setModel(value: string): Promise<void> { await this.state.update('autocomplete.model', value); }
}
