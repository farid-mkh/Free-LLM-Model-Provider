import type { CatalogEntry } from '../types';
// Package records are discovery hints, never evidence of pricing or availability.
const library: { all(): CatalogEntry[]; search(term: string): CatalogEntry[]; get(id: string): CatalogEntry | null; providers(): { name: string; count: number }[]; byProvider(name: string): CatalogEntry[] } = require('free-llm-models');
export class ModelCatalog {
  all() { return library.all().filter(valid); }
  search(term: string) { return library.search(term).filter(valid); }
  get(id: string) { const result = library.get(id); return result && valid(result) ? result : null; }
  providers() { return library.providers(); }
  byProvider(name: string) { return library.byProvider(name).filter(valid); }
  matches(provider: string, id: string, name = id): boolean {
    const aliases: Record<string, string[]> = { llm7: ['llm7-io'], gemini: ['google-gemini'], openrouter: [], groq: [], cerebras: ['cerebras'], opencode: ['opencode'] };
    return (aliases[provider] ?? []).some(p => this.byProvider(p).some(m => m.id === id || m.name === id || m.name === name));
  }
}
function valid(value: unknown): value is CatalogEntry { const m = value as CatalogEntry; return !!m && typeof m.id === 'string' && typeof m.name === 'string' && typeof m.provider === 'string'; }
