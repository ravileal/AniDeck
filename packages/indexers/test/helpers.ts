/**
 * Test helpers: read the committed real feeds and fake the HTTP layer.
 *
 * Every feed under `fixtures/rss/` is a real capture (see fixtures/rss/README.md); tests must never
 * touch the network, so adapters get a `fetchImpl` that answers from those files.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { FetchLike, HttpResponseLike } from '../src/http.js';
import type { RawRelease } from '../src/port.js';

const FIXTURE_DIR = fileURLToPath(new URL('../../../fixtures/rss/', import.meta.url));

export function readFixture(name: string): string {
  return readFileSync(`${FIXTURE_DIR}${name}`, 'utf8');
}

export interface FetchCall {
  readonly url: string;
  readonly headers: Record<string, string>;
}

export interface FakeFetch {
  readonly fetchImpl: FetchLike;
  readonly calls: FetchCall[];
}

/** Answer every request from a URL → body map (matched by substring, first match wins). */
export function fakeFetch(routes: { match: string; body?: string; status?: number }[]): FakeFetch {
  const calls: FetchCall[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, headers: init.headers });
    const route = routes.find((candidate) => url.includes(candidate.match));
    if (route === undefined) throw new Error(`unexpected request in test: ${url}`);
    const status = route.status ?? 200;
    const response: HttpResponseLike = {
      ok: status >= 200 && status < 300,
      status,
      text: async () => route.body ?? '',
    };
    return response;
  };
  return { fetchImpl, calls };
}

/** Always answers the same body, regardless of the URL (used for merge/dedupe tests). */
export function fixedFetch(body: string): FakeFetch {
  return fakeFetch([{ match: '', body }]);
}

/** Minimal `RawRelease` for parser/scorer tests; only the fields a test cares about need naming. */
export function makeRawRelease(overrides: Partial<RawRelease> & { title: string }): RawRelease {
  return {
    indexer: 'nyaa',
    guid: `guid:${overrides.title}`,
    link: 'https://nyaa.si/download/1.torrent',
    torrentUrl: null,
    infoHash: null,
    size: 0,
    seeders: null,
    leechers: null,
    category: null,
    trusted: false,
    publishedAt: null,
    raw: {},
    ...overrides,
  };
}
