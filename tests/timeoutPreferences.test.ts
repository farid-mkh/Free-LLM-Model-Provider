import { describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({ workspace: { getConfiguration: () => ({ get: (_name: string, fallback: number) => fallback }) } }));

import { TimeoutPreferences } from '../src/services/timeoutPreferences';

describe('TimeoutPreferences', () => {
  it('uses the default and persists a chosen timeout', async () => {
    const saved = new Map<string, number>();
    const state = { get: (key: string) => saved.get(key), update: async (key: string, value: number) => { saved.set(key, value); } };
    const preferences = new TimeoutPreferences(state as any);
    expect(preferences.value()).toBe(60_000);
    await preferences.set(45_000);
    expect(new TimeoutPreferences(state as any).value()).toBe(45_000);
  });

  it('rejects values outside the supported range', async () => {
    const preferences = new TimeoutPreferences({ get: () => undefined, update: vi.fn() } as any);
    await expect(preferences.set(999)).rejects.toThrow(RangeError);
    await expect(preferences.set(300_001)).rejects.toThrow(RangeError);
  });
});
