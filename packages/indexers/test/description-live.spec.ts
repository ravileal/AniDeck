import { describe, expect, it } from 'vitest';

import { fetchReleaseDescription, type ReleaseDescription } from '../src/description.js';
import { fetchText } from '../src/http.js';
import { needsDescription, parseRelease } from '../src/parse.js';
import {
  DEFAULT_SEEDER_TIERS,
  DEFAULT_VALUE_SETS,
  DESCRIPTION_TOKENS,
  createScoringValueSets,
  descriptionTokenMatches,
} from '../src/values.js';
import type { ScoringValueSets } from '../src/values.js';

/**
 * Live probe (T14.1): the extractor against the pages Nyaa serves today.
 *
 * Opt-in (`LIVE_NYAA=1`) because it needs the network and the tracker is somebody else's machine —
 * the gate must not turn red because nyaa.si is down. What it proves that the fixtures cannot: the
 * `id="torrent-description"` marker, the nested-div scanner, the file-list selector and the six
 * tokens still agree with the real HTML, and that a real title plus a real page settles the subtitle
 * class the title left undecided.
 *
 * Run: `LIVE_NYAA=1 npx vitest run test/description-live.spec.ts --root packages/indexers`.
 */
const ENABLED = process.env['LIVE_NYAA'] === '1';
const QUERY = process.env['LIVE_NYAA_QUERY'] ?? 'Shingeki';
const CATEGORY = process.env['LIVE_NYAA_CATEGORY'] ?? '1_2';
const SAMPLE = 6;

/**
 * The profile the screen creates when the reader adds a description criterion: the same prices as
 * the title criterion, and `raw` at -100 because a page that says "sem legenda" settles what the
 * title could not. Nothing here is default — a description criterion costs a request, so it is opt-in.
 */
const DESCRIPTION_SUBS: ScoringValueSets = createScoringValueSets(
  [
    ...DEFAULT_VALUE_SETS.sets,
    {
      id: 'subsdesc',
      label: 'Legendas (descrição)',
      keyPrefix: 'subsdesc',
      source: 'description',
      values: [
        { id: 'ptbr', label: 'PT-BR', patterns: [], tokens: ['ptbr'], weight: 12 },
        { id: 'multi', label: 'Multi', patterns: [], tokens: ['multi'], weight: 10 },
        { id: 'raw', label: 'Raw', patterns: [], tokens: ['raw'], weight: -100 },
        { id: 'eng', label: 'Inglês', patterns: [], tokens: ['eng'], weight: 4 },
        { id: 'unknown', label: 'Sem sinal', patterns: [], weight: 0 },
      ],
    },
  ],
  DEFAULT_SEEDER_TIERS,
);

interface Probe {
  title: string;
  url: string;
  /** What the feed title said (`unknown` = it said nothing). */
  subsFromTitle: string | null;
  /** What the page added; the criterion's fallback when the page states no language. */
  subsFromPage: string | null;
  tokens: string[];
  textChars: number;
  files: number;
}

/** View URLs and row titles of the search page, in result order. */
function searchRows(html: string): { url: string; title: string }[] {
  const rows: { url: string; title: string }[] = [];
  for (const match of html.matchAll(/<a href="(\/view\/\d+)" title="([^"]*)"/g)) {
    const title = match[2]!
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&')
      .trim();
    if (title === '') continue;
    if (rows.some((row) => row.url.endsWith(match[1]!))) continue;
    rows.push({ url: `https://nyaa.si${match[1]!}`, title });
  }
  return rows;
}

describe.skipIf(!ENABLED)('live: the release page as a scoring input', () => {
  it('extracts the description and settles subtitles the title could not', async () => {
    const search = await fetchText(
      `https://nyaa.si/?f=0&c=${CATEGORY}&q=${encodeURIComponent(QUERY)}`,
      { timeoutMs: 20_000, retries: 0 },
    );
    const rows = searchRows(search).slice(0, SAMPLE);
    expect(rows.length).toBeGreaterThan(0);

    const probes: Probe[] = [];
    const pages: ReleaseDescription[] = [];
    for (const row of rows) {
      const fromTitle = parseRelease(row.title, DESCRIPTION_SUBS, CATEGORY);
      const description = await fetchReleaseDescription(row.url, { timeoutMs: 20_000, retries: 0 });
      if (description !== null) pages.push(description);
      const fromPage = parseRelease(row.title, DESCRIPTION_SUBS, CATEGORY, description);
      const text = description === null ? '' : [description.text, ...description.files].join('\n');
      probes.push({
        title: row.title,
        url: row.url,
        subsFromTitle: fromTitle.attributes?.['subs'] ?? null,
        subsFromPage: fromPage.attributes?.['subsdesc'] ?? null,
        tokens: DESCRIPTION_TOKENS.filter((token) => descriptionTokenMatches(token, text)),
        textChars: description?.text.length ?? 0,
        files: description?.files.length ?? 0,
      });
    }

    // The evidence the probe exists for: what each real release stated, one line per release.
    console.log(
      probes
        .map(
          (probe) =>
            `${probe.url}\n  title: ${probe.title}\n  subs: ${probe.subsFromTitle} -> ${probe.subsFromPage}` +
            ` | tokens: ${probe.tokens.join(',') || '(none)'} | text ${probe.textChars} chars, ${probe.files} files`,
        )
        .join('\n'),
    );

    // Every page that answered states something: an empty text would mean the scanner read the wrong
    // element, and the cache would then serve an empty verdict forever.
    for (const page of pages) {
      expect(page.text.length).toBeGreaterThan(0);
      expect(page.text.length).toBeLessThanOrEqual(4000);
    }
    // One page without a description container is normal (a bare upload); a majority would mean the
    // marker moved and the extractor is reading nothing.
    expect(pages.length).toBeGreaterThanOrEqual(Math.ceil(rows.length / 2));
    expect(probes.length).toBe(rows.length);

    // The catalogue must still speak the site's language, and a page that states a language must
    // land on it: that is the whole point of a description criterion.
    expect(probes.some((probe) => probe.tokens.length > 0)).toBe(true);
    for (const probe of probes) {
      if (probe.tokens.length === 0) continue;
      expect(probe.subsFromPage).not.toBe('unknown');
      expect(probe.subsFromPage).not.toBeNull();
      if (probe.tokens.includes('ptbr')) expect(probe.subsFromPage).toBe('ptbr');
    }

    // The gate is what keeps the extra request cheap: exactly the titles the subtitle pass left at
    // its fallback are the ones the api reads, and nothing else.
    const gated = rows.filter((row) =>
      needsDescription(parseRelease(row.title, DESCRIPTION_SUBS, CATEGORY), DESCRIPTION_SUBS),
    );
    console.log(`gate: ${gated.length} of ${rows.length} sample titles were worth one page read`);
    for (const probe of probes) {
      const undecided = probe.subsFromTitle === null || probe.subsFromTitle === 'unknown';
      expect(gated.some((row) => row.url === probe.url)).toBe(undecided);
    }
  }, 120_000);
});
