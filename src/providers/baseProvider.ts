import type { Model, ProviderId, ChatMessage } from '../types';
import type { StreamPart } from './openAICompatible';
export interface ProviderAdapter {
  readonly id: ProviderId; readonly label: string; readonly requiresKey: boolean; readonly status: string;
  /** Keyless providers that stay off until the user turns them on. */
  readonly optIn?: boolean;
  /** Runs locally, or the service states that it does not train on or collect this data. */
  readonly noTraining?: boolean;
  enabled?(): boolean;
  validateCredential?(key: string, signal: AbortSignal): Promise<void>;
  discover(key: string | undefined, signal: AbortSignal): Promise<Model[]>;
  stream(model: Model, messages: ChatMessage[], tools: object[], toolChoice: 'auto' | 'required' | undefined, key: string | undefined, signal: AbortSignal, emit: (part: StreamPart) => void, maxOutputTokens?: number): Promise<void>;
}
