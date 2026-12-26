import type { Model, ProviderId, ChatMessage } from '../types';
export interface ProviderAdapter {
  readonly id: ProviderId; readonly label: string; readonly requiresKey: boolean; readonly status: string;
  /** Keyless providers that stay off until the user turns them on. */
  readonly optIn?: boolean;
  enabled?(): boolean;
  validateCredential?(key: string, signal: AbortSignal): Promise<void>;
  discover(key: string | undefined, signal: AbortSignal): Promise<Model[]>;
  stream(model: Model, messages: ChatMessage[], tools: object[], toolChoice: 'auto' | 'required' | undefined, key: string | undefined, signal: AbortSignal, emit: (part: { text?: string; call?: { id: string; name: string; input: object } }) => void, maxOutputTokens?: number): Promise<void>;
}
