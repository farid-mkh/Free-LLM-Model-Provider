import type { ProviderAdapter } from './baseProvider';
import type { Model } from '../types';
export class CerebrasAdapter implements ProviderAdapter {
  readonly id = 'cerebras'; readonly label = 'Cerebras'; readonly requiresKey = true;
  readonly status = 'Free Trial is time limited; the models API does not prove a request is free.';
  async discover(): Promise<Model[]> { return []; }
  async stream(): Promise<void> { throw new Error(this.status); }
}
