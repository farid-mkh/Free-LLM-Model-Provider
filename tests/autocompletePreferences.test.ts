import { it, expect, vi } from 'vitest';
vi.mock('vscode', () => ({ workspace: { getConfiguration: () => ({ get: (_name: string, fallback: unknown) => fallback }) } }));
import { AutocompletePreferences } from '../src/services/autocompletePreferences';
it('persists enabled and first model across preference instances', async () => {
  const values = new Map<string, unknown>();
  const state = { get: (name: string) => values.get(name), update: async (name: string, value: unknown) => { values.set(name, value); } } as any;
  const first = new AutocompletePreferences(state);
  const changed = vi.fn();
  const subscription = first.onDidChange(changed);
  await first.setEnabled(true); await first.setModel('provider:model');
  expect(changed).toHaveBeenCalledTimes(2);
  subscription.dispose();
  await first.setModel('provider:model');
  expect(changed).toHaveBeenCalledTimes(2);
  const reopened = new AutocompletePreferences(state);
  expect(reopened.enabled()).toBe(true);
  expect(reopened.model()).toBe('provider:model');
});
