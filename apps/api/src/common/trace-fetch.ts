import { currentTraceparent } from '../trace/trace-context.js';

/**
 * Headers de um request outbound com o `traceparent` do contexto inbound.
 * Sem traceparent, devolve o init original (nada e' inventado — sintese OFF).
 * `Headers` preserva o que o chamador ja mandou (Accept, Content-Type, etc.).
 */
export function withTraceHeaders(init?: RequestInit): RequestInit {
  const traceparent = currentTraceparent();
  if (!traceparent) return init ?? {};
  const headers = new Headers(init?.headers ?? undefined);
  headers.set('traceparent', traceparent);
  return { ...(init ?? {}), headers };
}

/** `fetch` outbound com propagacao de traceparent (hub, transmission, translator, player). */
export function fetchWithTrace(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  return fetch(input, withTraceHeaders(init));
}
