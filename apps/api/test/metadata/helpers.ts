/**
 * Test helpers for T2.1. Every AniList answer here comes from `fixtures/anilist/*.json` (real
 * captures, see that directory's README); `fetchImpl` is a plain function, so the suite never
 * opens a socket. The clock is fake too, which lets the cache and the 700 ms pacer be tested
 * without waiting 30 minutes or a second.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { TtlCache } from '../../src/metadata/cache.js';
import { AniListClient } from '../../src/metadata/client.js';
import type {
  AniListFetchLike,
  AniListRequestInit,
  AniListResponseLike,
  CacheValue,
} from '../../src/metadata/client.js';
import { RequestQueue } from '../../src/metadata/rate-limit.js';

/** `apps/api/test/metadata/` → repo root. */
const FIXTURE_DIR = fileURLToPath(new URL('../../../../fixtures/anilist/', import.meta.url));

export function readFixture(name: string): string {
  return readFileSync(`${FIXTURE_DIR}${name}`, 'utf8');
}

export function fixtureJson(name: string): unknown {
  return JSON.parse(readFixture(name)) as unknown;
}

/** Monotonic fake clock: `sleep` advances it, `advance` simulates time passing between calls. */
export class FakeClock {
  ms = 1_000_000;
  readonly sleeps: number[] = [];

  readonly now = (): number => this.ms;

  readonly sleep = async (ms: number): Promise<void> => {
    this.sleeps.push(ms);
    this.ms += ms;
  };

  advance(ms: number): void {
    this.ms += ms;
  }
}

/** One request the client made, with the GraphQL payload already decoded. */
export interface FetchCall {
  readonly url: string;
  readonly init: AniListRequestInit;
  readonly payload: unknown;
}

export interface ProgrammedResponse {
  status?: number;
  /** Raw body text — pass `readFixture(...)` to replay a recorded response. */
  body?: string;
  /** Lowercase header names. */
  headers?: Record<string, string>;
  /** Throw this instead of answering (network failure / abort). */
  error?: Error;
}

export interface FakeFetch {
  readonly fetchImpl: AniListFetchLike;
  readonly calls: FetchCall[];
}

export type Responder = (call: FetchCall) => ProgrammedResponse | Promise<ProgrammedResponse>;

/** `fetch` replacement that answers from a responder function and records every call. */
export function programmedFetch(responder: Responder): FakeFetch {
  const calls: FetchCall[] = [];

  const fetchImpl: AniListFetchLike = async (url, init) => {
    let payload: unknown = null;
    try {
      payload = JSON.parse(init.body) as unknown;
    } catch {
      payload = null;
    }
    const call: FetchCall = { url, init, payload };
    calls.push(call);

    const programmed = await responder(call);
    if (programmed.error !== undefined) throw programmed.error;

    const status = programmed.status ?? 200;
    const headers = programmed.headers ?? {};
    const response: AniListResponseLike = {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
      text: async () => programmed.body ?? '',
    };
    return response;
  };

  return { fetchImpl, calls };
}

/** Programmed answer carrying a JSON body. */
export function json(
  body: unknown,
  extra: Omit<ProgrammedResponse, 'body'> = {},
): ProgrammedResponse {
  return { ...extra, body: JSON.stringify(body) };
}

export interface Harness {
  readonly client: AniListClient;
  readonly clock: FakeClock;
  readonly http: FakeFetch;
  readonly cache: TtlCache<CacheValue>;
  readonly queue: RequestQueue;
}

/** Client wired to a fake clock, a fake HTTP layer and the real cache/pacer implementations. */
export function makeHarness(
  responder: Responder,
  options: {
    timeoutMs?: number;
    ttlMs?: number;
    minIntervalMs?: number;
    maxEntries?: number;
    retryAfterCapMs?: number;
  } = {},
): Harness {
  const clock = new FakeClock();
  const http = programmedFetch(responder);
  const cache = new TtlCache<CacheValue>({
    ttlMs: options.ttlMs,
    maxEntries: options.maxEntries,
    now: clock.now,
  });
  const queue = new RequestQueue({
    minIntervalMs: options.minIntervalMs ?? 700,
    now: clock.now,
    sleep: clock.sleep,
  });
  const client = new AniListClient({
    fetchImpl: http.fetchImpl,
    cache,
    queue,
    now: clock.now,
    sleep: clock.sleep,
    timeoutMs: options.timeoutMs,
    retryAfterCapMs: options.retryAfterCapMs,
  });

  return { client, clock, http, cache, queue };
}

/** GraphQL operation name of a recorded call (the client sends exactly two documents). */
export function operationOf(call: FetchCall): 'SearchAnime' | 'AnimeById' | 'unknown' {
  const query = (call.payload as { query?: unknown } | null)?.query;
  if (typeof query !== 'string') return 'unknown';
  if (query.includes('query SearchAnime')) return 'SearchAnime';
  if (query.includes('query AnimeById')) return 'AnimeById';
  return 'unknown';
}

/** Variables of a recorded call. */
export function variablesOf(call: FetchCall): Record<string, unknown> {
  const variables = (call.payload as { variables?: unknown } | null)?.variables;
  return typeof variables === 'object' && variables !== null
    ? (variables as Record<string, unknown>)
    : {};
}
