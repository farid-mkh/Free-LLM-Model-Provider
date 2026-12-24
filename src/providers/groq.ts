import type { ProviderAdapter } from './baseProvider';
import type { Model } from '../types';
export class GroqAdapter implements ProviderAdapter {
  readonly id = 'groq'; readonly label = 'Groq'; readonly requiresKey = true;
  readonly status = 'Free-plan access depends on account tier; the models API does not provide billing eligibility.';
  async discover(): Promise<Model[]> { return []; }
  async stream(): Promise<void> { throw new Error(this.status); }
}
