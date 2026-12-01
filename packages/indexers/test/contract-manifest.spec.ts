/**
 * Offline half of the shape fingerprint (T1.7): the committed indexer captures must still match
 * the committed manifest.
 *
 * The manifest is written by `scripts/snapshot-contracts.mjs --write` from live responses and from
 * these very files. Replacing a capture without regenerating the manifest therefore fails here,
 * before review, and a swapped `<nyaa:infoHash>` looks like a deliberate diff instead of a "green"
 * test run against a feed nobody checked.
 *
 * No socket is opened: every byte comes from `fixtures/rss/` and `fixtures/browse/`.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { MANIFEST_PATH, SOURCES, shapeOfText } from '../../../scripts/contract-shape.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** Sources this package parses; the AniList half lives in the api suite. */
const INDEXER_SOURCES = new Set(['nyaa-rss', 'nyaa-browse', 'tokyotosho-rss']);

interface CaptureFingerprint {
  readonly path: string;
  readonly count: number;
  readonly bucket: string;
  readonly [key: string]: unknown;
}

interface SourceFingerprint {
  readonly kind: 'xml' | 'html' | 'json';
  readonly live: { readonly status: number; readonly count: number };
  readonly captures: readonly CaptureFingerprint[];
}

interface Manifest {
  readonly version: number;
  readonly sources: Record<string, SourceFingerprint>;
}

const manifest = JSON.parse(readFileSync(`${ROOT}${MANIFEST_PATH}`, 'utf8')) as Manifest;
const sources = SOURCES.filter((source) => INDEXER_SOURCES.has(source.id));

describe('external contract manifest — indexer captures', () => {
  it('fingerprints all eight sources, not just the ones this suite reads', () => {
    expect(Object.keys(manifest.sources).sort()).toEqual(SOURCES.map((source) => source.id).sort());
  });

  for (const source of sources) {
    describe(source.id, () => {
      const recorded = manifest.sources[source.id];

      it('has a live fingerprint from a 200 response', () => {
        expect(recorded).toBeDefined();
        expect(recorded?.live.status).toBe(200);
        expect(recorded?.live.count).toBeGreaterThan(0);
      });

      it('pins at least one committed capture', () => {
        expect(recorded?.captures.length ?? 0).toBeGreaterThan(0);
      });

      for (const capture of recorded?.captures ?? []) {
        it(`${capture.path} still has the recorded shape`, () => {
          const { path, ...expected } = capture;
          const actual = shapeOfText(source, readFileSync(`${ROOT}${path}`, 'utf8'));
          expect(actual).toEqual(expected);
        });
      }
    });
  }
});
