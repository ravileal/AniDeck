import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { makeRawRelease } from './helpers.js';

import { parseRelease } from '../src/parse.js';
import { DEFAULT_SCORE_PROFILE } from '../src/profile.js';
import type { ReleaseVerdict } from '../src/score.js';
import { scoreRelease } from '../src/score.js';

/**
 * Fixture corpus: real titles captured from Nyaa and TokyoTosho with
 * `bash scripts/probe-indexers.sh --sample` (see `fixtures/releases/README.md`). The assertions
 * come from `expected.json` so refreshing the corpus never means editing test code.
 */

const FIXTURE_DIR = fileURLToPath(new URL('../../../fixtures/releases/', import.meta.url));

interface ExpectedRelease {
  resolution: '480p' | '720p' | '1080p' | '2160p' | null;
  episodes: number[];
  subs: 'ptbr' | 'multi' | 'eng' | 'raw' | 'unknown';
  verdict: ReleaseVerdict;
}

const titles = readFileSync(`${FIXTURE_DIR}titles.txt`, 'utf8')
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line !== '');

const expected = JSON.parse(readFileSync(`${FIXTURE_DIR}expected.json`, 'utf8')) as Record<
  string,
  ExpectedRelease
>;

describe('release fixture corpus', () => {
  it('holds at least 20 unique real titles', () => {
    expect(titles.length).toBeGreaterThanOrEqual(20);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it('maps every title, and only those titles, in expected.json', () => {
    expect(Object.keys(expected).sort()).toEqual([...titles].sort());
  });

  it('covers both a PT-BR and a non-PT-BR verdict', () => {
    const verdicts = new Set(Object.values(expected).map((entry) => entry.verdict));
    expect(verdicts.has('accepted')).toBe(true);
    expect(verdicts.has('unsure')).toBe(true);
  });

  it.each(titles)('parses and scores %s', (title) => {
    const wanted = expected[title];
    expect(wanted, `missing expectation for ${title}`).toBeDefined();

    const parsed = parseRelease(title);
    expect(parsed.resolution).toBe(wanted?.resolution);
    expect(parsed.episodes).toEqual(wanted?.episodes);
    expect(parsed.subs).toBe(wanted?.subs);
    // T12.1: the same four values are now entries of the attribute map, and the aliases mirror it.
    expect(Object.keys(parsed.attributes)).toEqual(['subs', 'resolution', 'codec', 'source']);
    expect(parsed.attributes).toMatchObject({
      subs: parsed.subs,
      resolution: parsed.resolution,
      codec: parsed.codec,
      source: parsed.source,
    });
    expect(parsed.confidence).toBeGreaterThanOrEqual(0);
    expect(parsed.confidence).toBeLessThanOrEqual(1);

    const scored = scoreRelease(parsed, makeRawRelease({ title }), DEFAULT_SCORE_PROFILE);
    expect(scored.verdict).toBe(wanted?.verdict);
    expect(scored.rejectedReason).toBeNull();
  });
});
