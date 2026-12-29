import { randomUUID } from 'node:crypto';
import { ProviderError, type ChatMessage, type Model } from '../types';
export type StreamPart = { progress?: boolean; usage?: { input: number; output: number }; truncated?: boolean; text?: string; call?: { id: string; name: string; input: object; extra?: unknown } };
export function freePrice(record: unknown): boolean {
  const p = record as Record<string, unknown> | null;
  if (!p || typeof p !== 'object') return false;
  const keys = ['prompt', 'completion', 'request', 'image', 'input', 'output'];
  const present = keys.filter(k => p[k] !== undefined);
  const hasTokenPrices = (present.includes('prompt') && present.includes('completion')) || (present.includes('input') && present.includes('output'));
  return hasTokenPrices && present.every(k => p[k] === 0 || p[k] === '0');
}
export async function fetchJson(url: string, key: string | undefined, signal: AbortSignal): Promise<any> {
  let response: Response;
  try { response = await fetch(url, { headers: key ? { Authorization: `Bearer ${key}` } : {}, signal }); }
  catch (e) { throw transportError(e); }
  if (!response.ok) throw httpError(response);
  try { return await response.json(); } catch { throw new ProviderError('protocol', 'Invalid provider JSON response'); }
}
export function httpError(response: Response): ProviderError {
  if (response.status === 401) return new ProviderError('auth', 'Provider rejected the API key.');
  if (response.status === 403) return new ProviderError('auth', 'Provider denied access. Check account permissions, network policy, and region.');
  if (response.status === 429) return new ProviderError('rate_limit', 'Provider quota or rate limit reached.', response.headers.get('retry-after') ?? undefined);
  if (response.status === 413) return new ProviderError('provider', 'Request is too large for this provider\'s limit (HTTP 413).');
  return new ProviderError('provider', `Provider returned HTTP ${response.status}.`);
}
function transportError(error: unknown): ProviderError {
  if (error instanceof Error && error.name === 'AbortError') return new ProviderError('cancelled', 'Request cancelled or timed out.');
  return new ProviderError('provider', 'Provider connection failed.');
}
export class ChatSseParser {
  private buffer = ''; private calls = new Map<number, { id: string; name: string; arguments: string; extra?: unknown }>(); private ended = false; private truncated = false; private usage: StreamPart['usage'];
  constructor(private readonly emit: (part: StreamPart) => void) {}
  push(chunk: string) {
    this.buffer = (this.buffer + chunk).replace(/\r\n/g, '\n');
    let at: number;
    while ((at = this.buffer.indexOf('\n\n')) >= 0) {
      const event = this.buffer.slice(0, at); this.buffer = this.buffer.slice(at + 2);
      const data = event.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
      if (!data) continue;
      if (data === '[DONE]') { this.ended = true; continue; }
      let payload: any;
      try { payload = JSON.parse(data); } catch { throw new ProviderError('protocol', 'Malformed streaming response.'); }
      if (payload.error) {
        if (Number(payload.error.code) === 429 || /rate.?limit|quota/i.test(`${payload.error.code} ${payload.error.type}`)) throw new ProviderError('rate_limit', 'Provider quota or rate limit reached.');
        throw new ProviderError('provider', 'Provider reported a streaming error.');
      }
      // Groq reports usage under x_groq. Earlier chunks may carry null.
      const usage = payload.usage ?? payload.x_groq?.usage;
      if (Number.isFinite(usage?.prompt_tokens) && Number.isFinite(usage?.completion_tokens)) this.usage = { input: usage.prompt_tokens, output: usage.completion_tokens };
      if (payload.choices?.[0]?.finish_reason === 'length') this.truncated = true;
      const delta = payload.choices?.[0]?.delta;
      if (typeof delta?.content === 'string' && delta.content) this.emit({ text: delta.content });
      // Reasoning and tool call fragments show nothing yet, but the model is still working.
      else if (delta?.reasoning || delta?.reasoning_content || delta?.reasoning_details?.length || delta?.tool_calls?.length) this.emit({ progress: true });
      for (const call of delta?.tool_calls ?? []) {
        // Some providers send complete tool calls without an index.
        const index = typeof call.index === 'number' ? call.index : call.id && call.function?.name ? this.calls.size : undefined;
        if (index === undefined) throw new ProviderError('protocol', 'Tool call lacks an index.');
        const prior = this.calls.get(index) ?? { id: '', name: '', arguments: '' };
        prior.id += call.id ?? ''; prior.name += call.function?.name ?? ''; prior.arguments += call.function?.arguments ?? '';
        if (call.extra_content) prior.extra = call.extra_content;
        this.calls.set(index, prior);
      }
    }
  }
  finish() {
    if (!this.ended) throw new ProviderError('protocol', 'Streaming response ended without completion marker.');
    if (this.truncated) this.emit({ truncated: true });
    if (this.usage) this.emit({ usage: this.usage });
    for (const call of this.calls.values()) {
      if (!call.id && call.name) call.id = `call_${randomUUID()}`;
      if (!call.id || !call.name) throw new ProviderError('protocol', 'Incomplete tool call.');
      let input: object;
      try { input = JSON.parse(call.arguments || '{}'); } catch { throw new ProviderError('protocol', 'Invalid tool call arguments.'); }
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ProviderError('protocol', 'Invalid tool call input.');
      this.emit({ call: { id: call.id, name: call.name, input, ...(call.extra ? { extra: call.extra } : {}) } });
    }
  }
}
export async function streamChat(url: string, model: Model, messages: ChatMessage[], tools: object[], toolChoice: 'auto' | 'required' | undefined, key: string | undefined, signal: AbortSignal, emit: (part: StreamPart) => void, maxOutputTokens?: number, extraBody?: object) {
  let response: Response;
  try { response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify({ model: model.remoteId, messages, stream: true, ...(maxOutputTokens ? { max_tokens: maxOutputTokens } : {}), ...(tools.length ? { tools, tool_choice: toolChoice ?? 'auto' } : {}), ...extraBody }), signal }); }
  catch (e) { throw transportError(e); }
  if (!response.ok) throw httpError(response);
  if (!response.body) throw new ProviderError('protocol', 'Provider returned no stream.');
  const reader = response.body.getReader(), decoder = new TextDecoder(), parser = new ChatSseParser(emit);
  try { while (true) { const { done, value } = await reader.read(); if (done) break; parser.push(decoder.decode(value, { stream: true })); } parser.push(decoder.decode()); parser.finish(); }
  catch (e) { if (signal.aborted) throw new ProviderError('cancelled', 'Request cancelled or timed out.'); throw e; }
  finally { reader.releaseLock(); }
}

/** For short requests such as autocomplete, where reasoning would spend the whole output budget before any text. */
export async function streamShort(extraBody: object | undefined, ...args: Parameters<typeof streamChat>): Promise<void> {
  const [url, model, messages, tools, choice, key, signal, emit, maxOutputTokens] = args;
  const send = (extra: object | undefined) => streamChat(url, model, messages, tools, choice, key, signal, emit, maxOutputTokens === undefined ? undefined : Math.max(maxOutputTokens, 1024), extra);
  if (maxOutputTokens === undefined) return send(extraBody);
  try { await send({ ...extraBody, reasoning: { enabled: false } }); }
  catch (error) {
    // Some models reject the option because they always reason. Nothing has been emitted at that point.
    if (!(error instanceof ProviderError) || !error.message.includes('HTTP 400')) throw error;
    await send(extraBody);
  }
}
