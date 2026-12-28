import * as vscode from 'vscode';
import type { AutocompletePreferences } from '../services/autocompletePreferences';
import type { FreeLanguageModelProvider } from '../copilot/languageModelProvider';

type Action = 'autocomplete' | 'chat' | 'panel' | 'diagnostics' | 'probe' | 'commit' | 'review' | 'status';
type ActionItem = vscode.QuickPickItem & { action: Action };

export class StatusMenu implements vscode.Disposable {
  private picker: vscode.QuickPick<ActionItem> | undefined;
  constructor(
    private readonly autocomplete: AutocompletePreferences,
    private readonly models: FreeLanguageModelProvider,
    private readonly openPanel: () => void,
    private readonly updatePanel: () => Promise<void>,
    private readonly showDiagnostics: () => void
  ) {}

  show(): void {
    if (this.picker) { this.picker.show(); return; }
    const picker = vscode.window.createQuickPick<ActionItem>();
    this.picker = picker;
    picker.title = 'Free LLM quick controls';
    picker.placeholder = 'Choose a setting or open details';
    picker.matchOnDescription = true;
    const items = (): ActionItem[] => {
      const chat = vscode.workspace.getConfiguration('freeLlm').get<boolean>('showInCopilot', true);
      const enabled = this.autocomplete.enabled();
      const selected = this.models.getModelInformation(this.autocomplete.model());
      return [
        { action: 'autocomplete', label: `${enabled ? '$(check)' : '$(circle-slash)'} Inline autocomplete`, description: `${enabled ? 'On' : 'Off'} · ${selected?.name ?? 'Choose a model in the full panel'}` },
        { action: 'chat', label: `${chat ? '$(check)' : '$(circle-slash)'} Free LLM models in Copilot Chat and Agent`, description: chat ? 'On' : 'Off' },
        { action: 'panel', label: '$(settings-gear) Open full provider panel', description: 'Models, keys, and priority' },
        { action: 'diagnostics', label: '$(list-unordered) Show diagnostics', description: 'Request results and failures' },
        { action: 'probe', label: '$(play) Diagnose autocomplete', description: 'Check the selected model in the editor' },
        { action: 'commit', label: '$(git-commit) Generate commit message', description: 'Sends your staged diff to a model' },
        { action: 'review', label: '$(search) Review my changes', description: 'Sends your uncommitted diff to a model' },
        { action: 'status', label: '$(pulse) Show provider status', description: 'Providers and cooldowns' }
      ];
    };
    picker.items = items();
    let working = false;
    picker.onDidAccept(() => {
      if (working) return;
      const action = (picker.activeItems[0] ?? picker.selectedItems[0])?.action;
      if (!action) return;
      working = true;
      void (async () => {
        try {
          if (action === 'autocomplete') await this.autocomplete.setEnabled(!this.autocomplete.enabled());
          else if (action === 'chat') {
            const config = vscode.workspace.getConfiguration('freeLlm');
            await config.update('showInCopilot', !config.get<boolean>('showInCopilot', true), vscode.ConfigurationTarget.Global);
            this.models.notifyChatVisibilityChanged();
          } else {
            picker.hide();
            if (action === 'panel') this.openPanel();
            else if (action === 'diagnostics') this.showDiagnostics();
            else await vscode.commands.executeCommand({ probe: 'freeLlm.diagnoseAutocomplete', commit: 'freeLlm.generateCommitMessage', review: 'freeLlm.reviewChanges', status: 'freeLlm.showProviderStatus' }[action]);
            return;
          }
          await this.updatePanel();
          picker.items = items();
          picker.activeItems = picker.items.filter(item => item.action === action);
          picker.value = '';
        } catch { picker.prompt = 'Could not change this setting. Try again or open the full panel.'; }
        finally { picker.busy = false; working = false; }
      })();
      picker.busy = true;
    });
    picker.onDidHide(() => { if (this.picker === picker) this.picker = undefined; picker.dispose(); });
    picker.show();
  }

  dispose() { this.picker?.dispose(); this.picker = undefined; }
}
