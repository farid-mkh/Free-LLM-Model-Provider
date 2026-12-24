import { it, expect, vi } from 'vitest';
vi.mock('vscode', () => ({ workspace: { getConfiguration: () => ({ get: (_name: string, fallback: unknown) => fallback }) } }));
import { AutocompletePreferences } from '../src/services/autocompletePreferences';
it('persists enabled and first model across preference instances', async () => {
  const values = new Map<string, unknown>();
  const state = { get: (name: string) => values.get(name), update: async (name: string, value: unknown) => { values.set(name, value); } } as any;
  const first = new AutocompletePreferences(state);
  await first.setEnabled(true); await first.setModel('provider:model');
  const reopened = new AutocompletePreferences(state);
  expect(reopened.enabled()).toBe(true);
  expect(reopened.model()).toBe('provider:model');
});
