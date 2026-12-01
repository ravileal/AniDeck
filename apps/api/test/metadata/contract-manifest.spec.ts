/**
 * Offline half of the shape fingerprint for AniList (T1.7 / T3.4).
 *
 * Two independent assertions:
 *
 *   1. the committed `shape-*.json` captures still carry exactly the fingerprint the manifest
 *      records, so a re-capture without `--write` fails before review;
 *   2. every field path the three GraphQL documents select is present in the matching capture.
 *      This is the one that fires when someone edits `documents.ts` and quietly drops
 *      `bannerImage`, `studios` or `airingSchedule`: the manifest is not consulted, the capture is.
 *
 * The older `search-*.json` / `media-101573.json` fixtures predate the current selection set (they
 * were captured when the document had fewer fields), which is why the shape captures exist: they
 * are complete responses to exactly the documents committed today.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  MANIFEST_PATH,
  SOURCES,
  mediaPaths,
  pathPresent,
  selectionPaths,
  shapeOfText,
} from '../../../../scripts/contract-shape.mjs';
import { BY_ID_QUERY, SEARCH_QUERY, SEASON_QUERY } from '../../src/metadata/documents.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

const ANILIST_SOURCES = new Set(['anilist-search', 'anilist-by-id', 'anilist-season']);

const DOCUMENTS: Record<string, string> = { SEARCH_QUERY, BY_ID_QUERY, SEASON_QUERY };

/** One capture per document: a response is only evidence of the document that produced it. */
const CAPTURE_FOR_DOCUMENT: Record<string, string> = {
  SEARCH_QUERY: 'fixtures/anilist/shape-search-yagate.json',
  BY_ID_QUERY: 'fixtures/anilist/shape-media-101573.json',
  SEASON_QUERY: 'fixtures/anilist/shape-season-fall-2026.json',
};

interface CaptureFingerprint {
  readonly path: string;
  readonly count: number;
  readonly bucket: string;
  readonly [key: string]: unknown;
}

interface SourceFingerprint {
  readonly kind: 'xml' | 'html' | 'json';
  readonly document: string;
  readonly live: { readonly status: number; readonly count: number; readonly fields: unknown };
  readonly captures: readonly CaptureFingerprint[];
}

interface Manifest {
  readonly version: number;
  readonly sources: Record<string, SourceFingerprint>;
}

const manifest = JSON.parse(readFileSync(`${ROOT}${MANIFEST_PATH}`, 'utf8')) as Manifest;
const sources = SOURCES.filter((source) => ANILIST_SOURCES.has(source.id));

describe('external contract manifest — AniList captures', () => {
  it('covers the three documents the client can send', () => {
    expect(sources.map((source) => source.document)).toEqual([
      'SEARCH_QUERY',
      'BY_ID_QUERY',
      'SEASON_QUERY',
    ]);
  });

  for (const source of sources) {
    describe(source.id, () => {
      const recorded = manifest.sources[source.id];

      it('fingerprints the live response', () => {
        expect(recorded).toBeDefined();
        expect(recorded?.live.status).toBe(200);
        expect(recorded?.live.count).toBeGreaterThan(0);
      });

      it('fingerprints exactly the fields the document selects', () => {
        const liveFields = Object.keys(recorded?.live.fields ?? {}).sort();
        expect(liveFields).toEqual(mediaPaths(DOCUMENTS[source.document] ?? ''));
      });

      for (const capture of recorded?.captures ?? []) {
        it(`${capture.path} still has the recorded shape`, () => {
          const { path, ...expected } = capture;
          const actual = shapeOfText(source, readFileSync(`${ROOT}${path}`, 'utf8'), DOCUMENTS);
          expect(actual).toEqual(expected);
        });
      }
    });
  }

  it.each(Object.entries(CAPTURE_FOR_DOCUMENT))(
    '%s selects only paths the capture carries',
    (name, capturePath) => {
      const document = DOCUMENTS[name] ?? '';
      const capture = JSON.parse(readFileSync(`${ROOT}${capturePath}`, 'utf8')) as unknown;
      const missing = selectionPaths(document).filter((path) => !pathPresent(capture, path));

      expect(missing).toEqual([]);
    },
  );
});
