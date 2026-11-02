import {
  DEFAULT_SCORE_PROFILE,
  mergeScoreProfile,
  parseRelease,
  scoreWithContext,
} from '@ravileal/anime-tracker-indexers';
import type {
  ParsedRelease,
  RawRelease,
  ReleaseDescription,
  ReleaseVerdict,
  SeriesScoreProfile,
} from '@ravileal/anime-tracker-indexers';
import { describe, expect, it } from 'vitest';
import type { Release } from '../db/types.js';
import { selectBestReleaseForEpisode } from '../series/series.selection.js';
import type { SelectableRelease } from '../series/series.selection.js';
import { buildPreview, fileNamesEpisode, packFileForEpisode } from './scoring.preview.js';

/**
 * T15.2 at the unit level: `buildPreview` is the one ranking the download uses, and a row names the
 * release page it came from and — for a pack — the file that would be fetched for the episode.
 *
 * Fixtures are stored rows built here, never a live feed: the parser and the scorer are the real
 * ones, so what is proved is the api's ranking and page reading, not the indexer's parse.
 */

const SEASON = 1;

/** The candidate the specs preview with: the defaults plus the series' title alias. */
const PROFILE: SeriesScoreProfile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
  aliases: ['Yagate Kimi ni Naru'],
});

const parsedOf = (title: string): ParsedRelease => parseRelease(title, PROFILE.values, null);

const release = (
  id: number,
  title: string,
  options: {
    seeders?: number;
    verdict?: ReleaseVerdict;
    guid?: string;
    parsed?: ParsedRelease;
  } = {},
): Release => ({
  id,
  seriesId: 1,
  indexer: 'nyaa',
  title,
  guid: options.guid ?? `https://nyaa.si/view/${id}`,
  infoHash: null,
  size: 1_400_000_000,
  seeders: options.seeders ?? 10,
  category: null,
  parsed: (options.parsed ?? parsedOf(title)) as unknown as Release['parsed'],
  score: 0,
  verdict: options.verdict ?? 'accepted',
  rejectedReason: null,
  reasons: [],
  publishedAt: null,
  fetchedAt: '2026-11-01T00:00:00.000Z',
});

const rawOf = (row: Release): RawRelease => ({
  indexer: 'nyaa',
  title: row.title,
  guid: row.guid,
  link: '',
  torrentUrl: null,
  infoHash: null,
  size: row.size,
  seeders: row.seeders,
  leechers: null,
  category: row.category,
  trusted: false,
  publishedAt: null,
  raw: {},
});

/** The row as the grab's comparator sees it: re-parsed, re-scored, approved ones only. */
const approvedRows = (
  rows: readonly Release[],
  episode: number | null,
  profile: SeriesScoreProfile = PROFILE,
): SelectableRelease[] =>
  rows
    .map((row) => {
      const parsed = parsedOf(row.title);
      const scored = scoreWithContext(parsed, rawOf(row), profile, {
        season: SEASON,
        episode: episode ?? undefined,
      });
      return {
        id: row.id,
        verdict: scored.verdict,
        score: scored.score,
        seeders: row.seeders,
        fetchedAt: row.fetchedAt,
        parsed,
      };
    })
    .filter((row) => row.verdict === 'accepted');

const page = (url: string, files: string[]): ReleaseDescription => ({
  url,
  text: '',
  files,
});

const EP1 = '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]';
const PACK = '[SubsPlease] Yagate Kimi ni Naru (01-13) [1080p][PT-BR]';

/** The same candidate plus one rejected term, so a fixture can state a rejection as a rule. */
const blockedProfile: SeriesScoreProfile = mergeScoreProfile(PROFILE, {
  rejected: ['Erai-raws', 'Other'],
});

describe('buildPreview: the ranking is the download ranking', () => {
  it('puts the episode release first and agrees with selectBestReleaseForEpisode', () => {
    const rows = [release(1, EP1, { seeders: 2 }), release(2, PACK, { seeders: 400 })];

    const dto = buildPreview(rows, PROFILE, { season: SEASON, episode: 1 });

    expect(dto.episode).toBe(1);
    expect(dto.rows[0]?.id).toBe(1);
    expect(dto.rows[0]?.isPack).toBe(false);
    expect(dto.rows[0]?.id).toBe(selectBestReleaseForEpisode(approvedRows(rows, 1), 1)?.id);
    // The pack is not in the table at all: while an episode-specific release is approved, the grab
    // never ranks the pack, so the preview does not show it either (the fallback case is below).
    expect(dto.rows.map((row) => row.id)).toEqual([1]);
    expect(dto.rows.every((row) => row.isPack === false)).toBe(true);
  });

  it('keeps the episode release ahead of a pack that scores higher', () => {
    const rows = [release(1, EP1, { seeders: 2 }), release(2, PACK, { seeders: 900 })];
    const packScore = approvedRows([rows[1]!], 1)[0]?.score ?? 0;

    const dto = buildPreview(rows, PROFILE, { season: SEASON, episode: 1 });

    // The pack is worth more points and still loses: the ranking is the episode, not the number.
    expect(packScore).toBeGreaterThan(dto.rows[0]?.score ?? 0);
    expect(dto.rows.map((row) => row.id)).toEqual([1]);
    expect(dto.rows[0]?.isPack).toBe(false);
  });

  it('takes the pack only when nothing episode-specific is approved for the episode', () => {
    // Episode 5 has no episode-specific release; the batch covers it.
    const rows = [release(1, EP1, { seeders: 90 }), release(2, PACK, { seeders: 4 })];

    const dto = buildPreview(rows, PROFILE, { season: SEASON, episode: 5 });

    expect(dto.rows.map((row) => row.id)).toEqual([2]);
    expect(dto.rows[0]?.isPack).toBe(true);
    expect(dto.approvedCount).toBe(1);
  });

  it('never lets a rejected row reach the payload', () => {
    const rows = [
      release(1, EP1, { seeders: 10 }),
      release(2, '[Erai-raws] Yagate Kimi ni Naru - 01 [1080p][PT-BR]'),
      // Title gate: a different show whose title merely contains this one's alias.
      release(3, '[Other] Yagate Kimi ni Naru - 01 [480p][PT-BR]'),
    ];

    const dto = buildPreview(rows, blockedProfile, { season: SEASON, episode: 1 });

    expect(dto.releaseCount).toBe(3);
    expect(dto.approvedCount).toBe(dto.rows.length);
    expect(dto.rows.map((row) => row.id)).toEqual([1]);
  });

  it('caps the table at 20 rows and still reports the whole approved pool', () => {
    const rows = Array.from({ length: 25 }, (_, index) =>
      release(index + 1, `[SubsPlease] Yagate Kimi ni Naru - 01 [${index + 1} seed]`, {
        seeders: index + 1,
      }),
    );

    const dto = buildPreview(rows, PROFILE, { season: SEASON, episode: 1 });

    expect(dto.rows).toHaveLength(20);
    expect(dto.approvedCount).toBe(25);
    expect(dto.releaseCount).toBe(25);
  });

  it('ranks a film by score and seeders, with no episode and no file', () => {
    const rows = [
      release(1, '[SubsPlease] Yagate Kimi ni Naru the Movie [1080p][Eng]', { seeders: 3 }),
      release(2, '[SubsPlease] Yagate Kimi ni Naru the Movie [1080p][PT-BR]', { seeders: 30 }),
      release(3, '[SubsPlease] Yagate Kimi ni Naru the Movie [1080p][PT-BR]', { seeders: 4 }),
    ];

    const dto = buildPreview(
      rows,
      PROFILE,
      { season: SEASON, episode: null },
      new Map([['https://nyaa.si/view/2', page('https://nyaa.si/view/2', ['the movie.mkv'])]]),
    );

    expect(dto.episode).toBeNull();
    expect(dto.rows.map((row) => row.id)).toEqual([2, 3, 1]);
    expect(dto.rows.every((row) => row.isPack === false && row.file === null)).toBe(true);
  });

  it('carries the stored guid as the row url and never invents one', () => {
    const rows = [
      release(1, EP1, { guid: 'https://nyaa.si/view/1' }),
      release(2, '[SubsPlease] Yagate Kimi ni Naru - 10 [1080p][PT-BR]', { guid: '' }),
    ];

    const dto = buildPreview(rows, PROFILE, { season: SEASON, episode: 1 });

    expect(dto.rows[0]?.url).toBe('https://nyaa.si/view/1');

    const unnamed = buildPreview(rows, PROFILE, { season: SEASON, episode: 10 });
    expect(unnamed.rows[0]?.id).toBe(2);
    expect(unnamed.rows[0]?.url).toBeNull();
  });
});

describe('buildPreview: the file a pack would fetch', () => {
  const KAF_FILES = [
    '[KAF] Sousou no Frieren - S01E01.mkv',
    '[KAF] Sousou no Frieren - S01E02.mkv',
    '[KAF] Sousou no Frieren - S01E03.mkv',
  ];
  const FREIREN = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
    aliases: ['Sousou no Frieren'],
  });
  const KAF = 'Sousou.No.Frieren.S01.MULTi.1080p.BluRay.x265-KAF';

  it('names the file of the previewed episode from the page file list', () => {
    const rows = [release(260, KAF, { seeders: 20 })];
    const url = 'https://nyaa.si/view/2104695';
    rows[0]!.guid = url;

    const dto = buildPreview(
      rows,
      FREIREN,
      { season: SEASON, episode: 3 },
      new Map([[url, page(url, KAF_FILES)]]),
    );

    expect(dto.rows[0]).toMatchObject({ id: 260, isPack: true, file: KAF_FILES[2] });
  });

  it('answers null without a page, without a match, and when two files both match', () => {
    const rows = [release(260, KAF, { seeders: 20 })];
    const url = 'https://nyaa.si/view/2104695';
    rows[0]!.guid = url;

    const noPage = buildPreview(rows, FREIREN, { season: SEASON, episode: 3 });
    expect(noPage.rows[0]?.file).toBeNull();

    const noMatch = buildPreview(
      rows,
      FREIREN,
      { season: SEASON, episode: 3 },
      new Map([[url, page(url, ['readme.txt', '[KAF] Sousou no Frieren - S01E04.mkv'])]]),
    );
    expect(noMatch.rows[0]?.file).toBeNull();

    // Two files name episode 3 (a v2 inside the same torrent): the preview refuses to pick one.
    const ambiguous = buildPreview(
      rows,
      FREIREN,
      { season: SEASON, episode: 3 },
      new Map([
        [
          url,
          page(url, [
            '[KAF] Sousou no Frieren - S01E03.mkv',
            '[KAF] Sousou no Frieren - S01E03v2.mkv',
          ]),
        ],
      ]),
    );
    expect(ambiguous.rows[0]?.file).toBeNull();
  });

  it('answers null for an episode-specific row, whatever the page lists', () => {
    const rows = [release(1, EP1)];
    const url = rows[0]!.guid;

    const dto = buildPreview(
      rows,
      PROFILE,
      { season: SEASON, episode: 1 },
      new Map([[url, page(url, ['[SubsPlease] Yagate Kimi ni Naru - 01.mkv'])]]),
    );

    expect(dto.rows[0]?.isPack).toBe(false);
    expect(dto.rows[0]?.file).toBeNull();
  });

  it('reads the three markers and refuses a bare number or another season', () => {
    expect(fileNamesEpisode('Show - S01E03.mkv', 3, 1)).toBe(true);
    expect(fileNamesEpisode('[Group] Show E03 [1080p].mkv', 3, 1)).toBe(true);
    expect(fileNamesEpisode('Show - 03.mkv', 3, 1)).toBe(true);
    // A bare `03` is not a marker: `1080p`, a CRC or a year would match too.
    expect(fileNamesEpisode('Show S01 1080p x265-GRP.mkv', 3, 1)).toBe(false);
    // Another season's E03 is not this episode.
    expect(fileNamesEpisode('Show - S02E03.mkv', 3, 1)).toBe(false);
    // Episode 3 must not match episode 30.
    expect(fileNamesEpisode('Show - S01E30.mkv', 3, 1)).toBe(false);
    expect(packFileForEpisode(null, 3, 1)).toBeNull();
  });
});

describe('buildPreview: the live shape of the sandbox series', () => {
  const FREIREN = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
    aliases: ['Sousou no Frieren'],
    // The spinoff is a different AniList entry; T15.1's title gate rejects it, so this fixture
    // states that rejection as a rule. Without it the row is episode-specific and wins episode 1 by
    // construction — the reason T15.1 exists — and this test would prove the opposite of the truth.
    rejected: ['Piyoko'],
  });
  const KAF = 'Sousou.No.Frieren.S01.MULTi.1080p.BluRay.x265-KAF';
  const AUTISM =
    '[AUTISM] Sousou no Frieren - S01v2 (BD Remux 1080p AVC FLAC/TrueHD/AAC 2.0/5.1) [Dual-Audio, Multi-Audio, Multi-Sub] (English, 汉语, Filipino, Français, Deutsch, हिंदी, Bahasa Indonesia, Italiano, 한국어, Português, Русский, Español, ภาษาไทย, Tiếng Việt Dubs)';
  const BATCH = '[SubsPlease] Sousou no Frieren (01-13) (1080p) [Batch]';
  const MINI = '[Piyoko] Sousou no Frieren - Marumaru no Mahou (Mini Anime) - 01';
  const KAF_URL = 'https://nyaa.si/view/2104695';

  const rows = (): Release[] => [
    { ...release(260, KAF, { seeders: 20 }), guid: KAF_URL },
    release(326, AUTISM, { seeders: 30 }),
    release(335, BATCH, { seeders: 40 }),
    release(499, MINI, { seeders: 10 }),
  ];

  it('does not open on the mini-anime spinoff: the top row is an approved season pack', () => {
    const dto = buildPreview(
      rows(),
      FREIREN,
      { season: SEASON, episode: 1 },
      new Map([
        [
          KAF_URL,
          page(KAF_URL, [
            '[KAF] Sousou no Frieren - S01E01.mkv',
            '[KAF] Sousou no Frieren - S01E02.mkv',
          ]),
        ],
      ]),
    );

    expect(dto.episode).toBe(1);
    expect(dto.rows.map((row) => row.id)).not.toContain(499);
    // Measured on the merged tree: the remux (326) is the only row that claims subtitle
    // languages (`subs:multi`), so it is the release the grab takes — the honest answer for this
    // four-row fixture. The PT-BR packs T15.1 made reachable are not in it; the live call proves
    // those (see the spec's measured acceptance).
    expect(dto.rows.map((row) => row.id)).toEqual([326, 260, 335]);
    expect(dto.rows[0]).toMatchObject({
      isPack: true,
      file: null,
      reasons: expect.arrayContaining(['subs:multi']),
    });
    // The KAF pack names the file the grab would fetch for episode 1, straight from its page.
    expect(dto.rows[1]).toMatchObject({
      id: 260,
      isPack: true,
      file: '[KAF] Sousou no Frieren - S01E01.mkv',
      url: KAF_URL,
    });
    expect(dto.rows[0]?.score).toBeGreaterThan(dto.rows[1]?.score ?? 0);
    expect(dto.rows[1]?.score).toBeGreaterThan(dto.rows[2]?.score ?? 0);
  });
});
