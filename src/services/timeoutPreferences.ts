import * as vscode from 'vscode';

const DEFAULT_TIMEOUT_MS = 60_000;
export class TimeoutPreferences {
  constructor(private readonly state: vscode.Memento) {}
  value(): number {
    const saved = this.state.get<number>('request.timeoutMs') ?? vscode.workspace.getConfiguration('freeLlm').get<number>('requestTimeoutMs', DEFAULT_TIMEOUT_MS);
    return Number.isInteger(saved) && saved >= 1_000 && saved <= 300_000 ? saved : DEFAULT_TIMEOUT_MS;
  }
  async set(value: number): Promise<void> {
    if (!Number.isInteger(value) || value < 1_000 || value > 300_000) throw new RangeError('Timeout must be between 1,000 and 300,000 milliseconds.');
    await this.state.update('request.timeoutMs', value);
  }
}
