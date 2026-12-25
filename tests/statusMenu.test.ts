import { it, expect, vi } from 'vitest';

vi.mock('vscode', () => ({
  ConfigurationTarget: { Global: 1 },
  workspace: { getConfiguration: vi.fn() },
  window: { createQuickPick: vi.fn() },
  commands: { executeCommand: vi.fn() }
}));

import * as vscode from 'vscode';
import { StatusMenu } from '../src/ui/statusMenu';

it('toggles autocomplete and Copilot model visibility from one quick menu', async () => {
  let accept = () => {};
  const picker = { items: [] as any[], activeItems: [] as any[], selectedItems: [] as any[], onDidAccept: (callback: () => void) => { accept = callback; }, onDidHide: () => {}, show: vi.fn(), hide: vi.fn(), dispose: vi.fn(), busy: false, value: '' };
  vi.mocked(vscode.window.createQuickPick).mockReturnValue(picker as any);
  let enabled = true, chat = true;
  const preferences = { enabled: () => enabled, model: () => 'model', setEnabled: vi.fn(async (value: boolean) => { enabled = value; }) };
  const models = { getModelInformation: () => ({ name: 'Test model' }), notifyChatVisibilityChanged: vi.fn() };
  const config = { get: () => chat, update: vi.fn(async (_key: string, value: boolean) => { chat = value; }) };
  vi.mocked(vscode.workspace.getConfiguration).mockReturnValue(config as any);
  const updatePanel = vi.fn(async () => {});
  new StatusMenu(preferences as any, models as any, () => {}, updatePanel, () => {}).show();
  picker.activeItems = [picker.items[0]]; accept();
  await vi.waitFor(() => expect(picker.items[0].description).toContain('Off'));
  expect(enabled).toBe(false);
  expect(picker.items[0].description).toContain('Off');
  picker.activeItems = [picker.items[1]]; picker.selectedItems = []; accept();
  await vi.waitFor(() => expect(picker.items[1].description).toBe('Off'));
  expect(chat).toBe(false);
  expect(models.notifyChatVisibilityChanged).toHaveBeenCalledOnce();
  expect(updatePanel).toHaveBeenCalledTimes(2);
});

it('opens diagnostics from the status menu', async () => {
  let accept = () => {};
  const picker = { items: [] as any[], activeItems: [] as any[], selectedItems: [] as any[], onDidAccept: (callback: () => void) => { accept = callback; }, onDidHide: () => {}, show: vi.fn(), hide: vi.fn(), dispose: vi.fn() };
  vi.mocked(vscode.window.createQuickPick).mockReturnValue(picker as any);
  vi.mocked(vscode.workspace.getConfiguration).mockReturnValue({ get: () => true } as any);
  const showDiagnostics = vi.fn();
  new StatusMenu({ enabled: () => true, model: () => '' } as any, { getModelInformation: () => undefined } as any, () => {}, async () => {}, showDiagnostics).show();
  picker.activeItems = [picker.items.find(item => item.action === 'diagnostics')]; accept();
  await vi.waitFor(() => expect(showDiagnostics).toHaveBeenCalledOnce());
  expect(picker.hide).toHaveBeenCalledOnce();
});
