/**
 * Indexer port: the contract every RSS indexer adapter implements.
 *
 * Types only plus the one error class adapters are required to throw — no IO, no feed-specific
 * knowledge. `nyaa.ts` / `tokyotosho.ts` are the implementations; `registry.ts` wires them.
 *
 * A `RawRelease` is a *verbatim* view of one feed item: the adapters coerce types (bytes, numbers,
 * `Date`) but never interpret the title (resolution, group, episode range). That is T3.3's parser.
 */

/** Adapters that are actually implemented, plus the two measured as blocked (F4/F5). */
export type IndexerId = 'nyaa' | 'tokyotosho' | 'anidex' | 'animetosho';

import type { FetchLike, IndexerLogger } from './http-types.js';

/** A release search request. One request per series episode/pack, not per synonym. */
export interface TitleQuery {
  /** Title as handed to the indexer's `term`/`terms` parameter (romaji, english or a synonym). */
  readonly title: string;
  /**
   * The series' season. The Nyaa adapter appends `S<nn>` to the term when this is set, because the
   * RSS answers only the newest 75 rows and the older PT-BR packs of a finished cour are reachable
   * only through the season-qualified query (T15.1); TokyoTosho ignores it.
   */
  readonly season?: number;
  /** Carried for the parser/scorer of T3.3; v1 adapters do not put it in the URL. */
  readonly episode?: number;
  /** Absolute episode number (long-runners); carried only. */
  readonly absolute?: number;
  /**
   * Nyaa category ids (`1_2` = English-translated, `1_3` = Non-English-translated, `1_4` = raw).
   * Defaults per adapter when empty — Nyaa: `1_3` then `1_2` (plan §6), TokyoTosho: unused.
   */
  readonly categories: readonly string[];
  /**
   * How many seeder-ordered browse pages the Nyaa adapter reads per category, after its RSS terms.
   * `undefined`/`0` keeps the RSS-only behaviour; the adapter clamps it to `NYAA_BROWSE_PAGE_LIMIT`
   * (T34.3). TokyoTosho ignores it.
   */
  readonly browsePages?: number;
}

/** One feed item, typed but unparsed. `raw` keeps every field the feed sent for debugging. */
export interface RawRelease {
  readonly indexer: IndexerId;
  readonly title: string;
  /** Stable feed identifier; the dedupe key across categories and indexers. */
  readonly guid: string;
  /** The feed's `<link>`, verbatim. */
  readonly link: string;
  /** Direct `.torrent` URL when the feed exposes one, else `null`. */
  readonly torrentUrl: string | null;
  /** Lowercase 40-char hex infohash when the feed exposes one, else `null`. */
  readonly infoHash: string | null;
  /** Size in bytes; `0` when the feed omits it or it is not a number. */
  readonly size: number;
  /** `null` when the feed omits the field (some Nyaa items do). */
  readonly seeders: number | null;
  /** `null` when the feed omits the field. */
  readonly leechers: number | null;
  /** Human category label when the feed provides one (`Anime - English-translated`, `Anime`). */
  readonly category: string | null;
  readonly trusted: boolean;
  /** `null` when the feed has no parseable date. */
  readonly publishedAt: Date | null;
  /** Every flat field of the feed item, namespaced names kept as-is (`nyaa:seeders`, `link@href`). */
  readonly raw: Readonly<Record<string, string>>;
}

/** What the api/queue layers talk to; one implementation per indexer. */
export interface IndexerAdapter {
  readonly id: IndexerId;
  readonly displayName: string;
  /**
   * Search one title. Resolves to `[]` only for a genuine empty feed; every failure (HTTP,
   * timeout, malformed XML) rejects with `IndexerUnavailableError`.
   */
  search(query: TitleQuery): Promise<RawRelease[]>;
}

/** Injection points for the adapters: tests pass `fetchImpl`, prod uses `globalThis.fetch`. */
export interface IndexerAdapterOptions {
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
  readonly retries?: number;
  readonly logger?: IndexerLogger;
}

/**
 * Raised for anything that prevents an indexer from answering: non-2xx status, network error,
 * timeout, or a feed that does not parse. Carries enough context for the api to report *which*
 * indexer broke instead of silently returning fewer releases.
 */
export class IndexerUnavailableError extends Error {
  readonly indexer: IndexerId | null;
  readonly url: string | null;
  readonly status: number | null;
  /** `true` when a retry could plausibly help (5xx, network, timeout). */
  readonly retryable: boolean;

  constructor(
    message: string,
    details: {
      indexer?: IndexerId;
      url?: string;
      status?: number | null;
      retryable?: boolean;
      cause?: unknown;
    } = {},
  ) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.name = 'IndexerUnavailableError';
    this.indexer = details.indexer ?? null;
    this.url = details.url ?? null;
    this.status = details.status ?? null;
    this.retryable = details.retryable ?? false;
  }
}
