import type * as vscode from 'vscode';
import type { ProviderId } from '../types';
export class CredentialManager {
  constructor(private readonly secrets: vscode.SecretStorage) {}
  get(provider: ProviderId) { return this.secrets.get(`free-llm.provider.${provider}`); }
  set(provider: ProviderId, value: string) { return this.secrets.store(`free-llm.provider.${provider}`, value); }
  remove(provider: ProviderId) { return this.secrets.delete(`free-llm.provider.${provider}`); }
}
