import type { ProviderAdapter } from './baseProvider';
import type { Model } from '../types';
export class OpenCodeAdapter implements ProviderAdapter {
  readonly id = 'opencode'; readonly label = 'OpenCode'; readonly requiresKey = true;
  readonly status = 'Free chat models are restricted to OpenCode clients; external access is not exposed.';
  async discover(): Promise<Model[]> { return []; }
  async stream(): Promise<void> { throw new Error(this.status); }
}
