import type { ProviderAdapter } from './baseProvider';
import type { Model } from '../types';
export class GoogleGeminiAdapter implements ProviderAdapter {
  readonly id = 'gemini'; readonly label = 'Google Gemini'; readonly requiresKey = true;
  readonly status = 'Free-tier eligibility and pricing are account-dependent; no safe live pricing check is implemented.';
  async discover(): Promise<Model[]> { return []; }
  async stream(): Promise<void> { throw new Error(this.status); }
}
