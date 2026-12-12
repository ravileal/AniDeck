import { AsyncLocalStorage } from 'node:async_hooks';

/** Contexto por request: o traceparent recebido no inbound. Vazio = sem propagacao. */
export type TraceContext = { traceparent: string };

export const traceStorage = new AsyncLocalStorage<TraceContext>();

/** traceparent do request atual (ou vazio fora de um request/middleware). */
export function currentTraceparent(): string {
  return traceStorage.getStore()?.traceparent ?? '';
}

/** Roda `fn` com o traceparent informado no contexto assincrono (sintese OFF). */
export function runWithTraceparent<T>(traceparent: string, fn: () => T): T {
  return traceStorage.run({ traceparent: (traceparent || '').trim() }, fn);
}
