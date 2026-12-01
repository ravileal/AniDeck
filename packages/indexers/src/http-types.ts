/**
 * The HTTP shapes the indexer port names: the logger an adapter may write to and the `fetch` it may
 * be handed.
 *
 * They live apart from `http.ts` (which implements the client and throws the port's error) so the
 * port can type its options without importing the module that imports the port back.
 */

export interface IndexerLogger {
  debug(message: string, meta?: Record<string, unknown>): void;
}

/** Structural subset of `Response` so tests can return a plain object. */
export interface HttpResponseLike {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}

export interface FetchLikeInit {
  readonly signal: AbortSignal;
  readonly headers: Record<string, string>;
}

export type FetchLike = (url: string, init: FetchLikeInit) => Promise<HttpResponseLike>;
