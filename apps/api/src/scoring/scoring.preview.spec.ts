import {
  DEFAULT_SCORE_PROFILE,
  mergeScoreProfile,
  parseRelease,
  scoreWithContext,
} from '@ravileal/anideck-indexers';
import type {
  ParsedRelease,
  RawRelease,
  ReleaseDescription,
  ReleaseVerdict,
  SeriesScoreProfile,
} from '@ravileal/anideck-indexers';
import { describe, expect, it } from 'vitest';
import type { Release } from '../db/types.js';
import { selectBestReleaseForEpisode } from '../series/series.selection.js';
import type { SelectableRelease } from '../series/series.selection.js';
import {
  buildPreview,
  fileNamesEpisode,
  packFileForEpisode,
  previewLevelOne,
  readPreviewPages,
} from './scoring.preview.js';
import type { PageReader } from './scoring.preview.js';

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

const page = (url: string, files: string[], text = ''): ReleaseDescription => ({
  url,
  text,
  files,
});

const EP1 = '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]';
const PACK = '[SubsPlease] Yagate Kimi ni Naru (01-13) [1080p][PT-BR]';

/** The same candidate plus one rejected term, so a fixture can state a rejection as a rule. */
const blockedProfile: SeriesScoreProfile = mergeScoreProfile(PROFILE, {
  rejected: ['Erai-raws', 'Other'],
});

describe('buildPreview: the ranking is the download ranking', () => {
  it('puts the better-priced row first and agrees with selectBestReleaseForEpisode', () => {
    const rows = [release(1, EP1, { seeders: 2 }), release(2, PACK, { seeders: 400 })];

    const dto = buildPreview(rows, PROFILE, { season: SEASON, episode: 1 });

    expect(dto.episode).toBe(1);
    // The pack carries the same PT-BR price plus a full seeder tier, so it is the row the grab takes
    // even though it covers thirteen episodes (no pack rule, T16.0).
    expect(dto.rows[0]?.id).toBe(2);
    expect(dto.rows[0]?.isPack).toBe(true);
    expect(dto.rows[0]?.id).toBe(selectBestReleaseForEpisode(approvedRows(rows, 1), 1)?.id);
    expect(dto.rows.map((row) => row.id)).toEqual([2, 1]);
  });

  it('lets the pack take the first row when it prices higher (T16.0)', () => {
    const rows = [release(1, EP1, { seeders: 2 }), release(2, PACK, { seeders: 900 })];
    const packScore = approvedRows([rows[1]!], 1)[0]?.score ?? 0;

    const dto = buildPreview(rows, PROFILE, { season: SEASON, episode: 1 });

    expect(packScore).toBeGreaterThan(approvedRows([rows[0]!], 1)[0]?.score ?? 0);
    expect(dto.rows[0]?.score).toBe(packScore);
    expect(dto.rows.map((row) => row.id)).toEqual([2, 1]);
    expect(dto.rows[0]?.isPack).toBe(true);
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

  it('reads the .NNN. marker as season-agnostic and refuses near misses', () => {
    const dbz = 'Dragon Ball Z.005.LEVELS.1080p.x264-iKaos [v4] [CRC].mkv';

    expect(fileNamesEpisode(dbz, 5, 2)).toBe(true);
    expect(fileNamesEpisode(dbz, 5, 1)).toBe(true);
    expect(fileNamesEpisode(dbz, 5)).toBe(true);
    expect(fileNamesEpisode('Dragon Ball Z.001.LEVELS.1080p.x264-iKaos [v4] [CRC].mkv', 1, 2)).toBe(
      true,
    );
    // Exactly three digits between dots: every near miss stays out.
    const nearMisses = [
      ['Show.05.1080p.mkv', 5],
      ['Show.0005.1080p.mkv', 5],
      ['Show.1080p.x264.mkv', 5],
      ['Show.2024.1080p.mkv', 202],
      ['Show.2024.1080p.mkv', 24],
      ['Show.000.1080p.mkv', 0],
      ['Show x264 [ABCD1234].mkv', 264],
      ['Show [005] [1080p].mkv', 5],
      ['Show [ABCD005] [1080p].mkv', 5],
    ] as const;
    for (const [name, episode] of nearMisses) {
      expect(fileNamesEpisode(name, episode, 1)).toBe(false);
    }
    // The SxxEyy winner still decides first, season check included.
    expect(fileNamesEpisode('Show - S02E05 [005].mkv', 5, 1)).toBe(false);
    expect(fileNamesEpisode('Show - S02E05 [005].mkv', 5, 2)).toBe(true);
    // A folder name never leaks an episode into every file.
    expect(
      packFileForEpisode(
        page('https://nyaa.si/view/1', ['[Group] Show.005.Complete/Show - 01.mkv']),
        5,
        1,
      ),
    ).toBeNull();
  });

  it('names the pack preview file from the .NNN. marker', () => {
    const url = 'https://nyaa.si/view/1145';
    const files = [
      'Dragon Ball Z.001.LEVELS.1080p.x264-iKaos [v4] [CRC].mkv',
      'Dragon Ball Z.005.LEVELS.1080p.x264-iKaos [v4] [CRC].mkv',
      'Dragon Ball Z.011.LEVELS.1080p.x264-iKaos [v4] [CRC].mkv',
    ];
    const previewPage = page(url, files);

    expect(packFileForEpisode(previewPage, 5, 2)).toBe(files[1]);
    expect(packFileForEpisode(previewPage, 5, 1)).toBe(files[1]);
    expect(packFileForEpisode(previewPage, 6, 2)).toBeNull();
  });
});

/**
 * A `ReleaseDescriptionsService` stand-in: a URL → page table that records every URL it was asked
 * for, in order, so a spec can prove *which* pages a preview pays for.
 */
const fakeReader = (pages: Readonly<Record<string, ReleaseDescription>>) => {
  const asked: string[] = [];
  const service: PageReader = {
    async describe(candidates, options) {
      const maxFetches = options?.maxFetches ?? 20;
      const descriptions = new Map<string, ReleaseDescription>();
      let fetched = 0;
      let skipped = 0;
      for (const candidate of candidates) {
        if (!asked.includes(candidate.url)) asked.push(candidate.url);
        const found = pages[candidate.url];
        if (found === undefined) continue;
        if (fetched >= maxFetches) {
          skipped += 1;
          continue;
        }
        descriptions.set(candidate.url, found);
        fetched += 1;
      }
      return {
        descriptions,
        stats: { fetched, cached: 0, failed: 0, skipped, elapsedMs: 0 },
      };
    },
  };
  return { asked, service };
};

/** A season pack whose title states no subtitle class: the row a page can change the most. */
const PACK_UNKNOWN = '[SubsPlease] Yagate Kimi ni Naru (01-13) [1080p]';
const PACK_FILE = '[SubsPlease] Yagate Kimi ni Naru - 01 [PT-BR].mkv';

describe('T17.2 evidence is not decoration', () => {
  const url = 'https://nyaa.si/view/9001';
  const withPtbr = page(url, [PACK_FILE], 'Legendas: PT-BR');

  const rows = (): Release[] => [{ ...release(900, PACK_UNKNOWN, { seeders: 5 }), guid: url }];

  it('names a pack file without moving the subtitle class (32 vs 78)', () => {
    const context = { season: SEASON, episode: 1 };
    const titleOnly = buildPreview(rows(), PROFILE, context);
    const asDecoration = buildPreview(
      rows(),
      PROFILE,
      context,
      new Map(),
      new Map([[url, withPtbr]]),
    );
    const asEvidence = buildPreview(rows(), PROFILE, context, new Map([[url, withPtbr]]));

    // The title on its own: `unknown`, 32 points.
    expect(titleOnly.rows[0]?.score).toBe(32);
    // The page read only for the file is decoration: the class (`subs:unknown`) and the number stay.
    expect(asDecoration.rows[0]?.score).toBe(32);
    expect(asDecoration.rows[0]?.reasons).toContain('subs:unknown');
    expect(asDecoration.rows[0]?.file).toBe(PACK_FILE);
    // The same page as evidence is worth the ptbr class. That is the 46-point jump T17.2 removes
    // from the feed/preview disagreement: only a page the walk bought may move the number.
    expect(asEvidence.rows[0]?.score).toBe(78);
    expect(asEvidence.rows[0]?.file).toBe(PACK_FILE);
  });
});

describe('T17.2 the preview pays for the pages a description criterion needs', () => {
  const context = { season: SEASON, episode: 1 };

  /** The user's screen: the shipped sets plus one criterion whose source is the release page. */
  const withHardsub = (): SeriesScoreProfile =>
    mergeScoreProfile(PROFILE, {
      values: {
        sets: [
          ...PROFILE.values.sets,
          {
            id: 'hardsub',
            label: 'Hardsub',
            keyPrefix: 'hardsub',
            source: 'description',
            values: [
              { id: 'hard', label: 'Embutida', patterns: [], tokens: ['hardsub'], weight: 9 },
              { id: 'none', label: 'Sem sinal', patterns: [], weight: 0 },
            ],
          },
        ],
      },
    });

  it('reads the leader for a hardsub criterion even when its subtitle class cannot improve', async () => {
    const profile = withHardsub();
    const leader = release(1, EP1, { seeders: 40 });
    const other = release(2, '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][English Sub]', {
      seeders: 4,
    });
    const reader = fakeReader({
      [leader.guid]: page(leader.guid, [], 'Hardsub, legendas embutidas no vídeo'),
    });

    const reading = await readPreviewPages({
      releases: [leader, other],
      candidate: profile,
      context,
      service: reader.service,
      budget: 10,
    });

    expect(reader.asked).toEqual([leader.guid]);
    expect(reading.walk.pageReads).toBe(1);
    expect(reading.stats.fetched).toBe(1);

    const dto = buildPreview([leader, other], profile, context, reading.pages, reading.decoration);
    expect(dto.rows[0]?.reasons).toContain('hardsub:hard');
  });

  it('spends the same budget on evidence and on the pack files of the rows on screen', async () => {
    // Two packs on screen, one page each, and a budget of one: the walk reads the leader and the
    // decoration half finds nothing left to spend.
    const first = { ...release(1, PACK_UNKNOWN, { seeders: 40 }) };
    const second = {
      ...release(2, PACK_UNKNOWN, { seeders: 30 }),
      guid: 'https://nyaa.si/view/9002',
    };
    const reader = fakeReader({
      [first.guid]: page(first.guid, [PACK_FILE], 'Sem sinal de legenda'),
      [second.guid]: page(second.guid, [PACK_FILE], 'Sem sinal de legenda'),
    });

    const reading = await readPreviewPages({
      releases: [first, second],
      candidate: PROFILE,
      context,
      service: reader.service,
      budget: 1,
    });

    expect(reading.walk.pageReads + 0).toBe(1);
    expect(reader.asked).toEqual([first.guid]);
    expect(reading.decoration.size).toBe(0);
    expect(reading.stats.fetched).toBeLessThanOrEqual(1);
  });

  it('builds a log line with the pages read and how the walk stopped', async () => {
    // A title with no subtitle class: the walk does buy its page, the fake reader has none to give
    // (a neutral failure), and the line still says what the preview cost and how it ended.
    const leader = release(1, '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p]', { seeders: 40 });
    const reader = fakeReader({});

    const reading = await readPreviewPages({
      releases: [leader],
      candidate: PROFILE,
      context,
      service: reader.service,
      budget: 10,
    });

    expect(reading.logLine).toContain('descriptions:');
    expect(reading.logLine).toContain('stopped by');
    expect(reading.walk.pageReads).toBe(1);
    expect(reading.walk.stoppedBy).toBe('exhausted');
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

/**
 * T18.2: a pack's page names the episodes it carries, so the preview must use that list instead of
 * "a pack covers everything". The file list is coverage, never a price — the row keeps the score its
 * title earned.
 */
describe('T18.2 a pack covers what its file list names', () => {
  const PACK_TITLE = '[SubsPlease] Yagate Kimi ni Naru S01 [1080p]';
  const PACK_URL = 'https://nyaa.si/view/9101';
  const FILES = Array.from(
    { length: 27 },
    (_, index) => `[SubsPlease] Yagate Kimi ni Naru - ${String(index + 1).padStart(2, '0')}.mkv`,
  );

  const rows = (): Release[] => [{ ...release(910, PACK_TITLE, { seeders: 20 }), guid: PACK_URL }];
  const decoration = () => new Map([[PACK_URL, page(PACK_URL, FILES)]]);

  it('offers the pack for episode 1 and withholds it from episode 28', () => {
    const first = buildPreview(
      rows(),
      PROFILE,
      { season: SEASON, episode: 1 },
      new Map(),
      decoration(),
    );
    const later = buildPreview(
      rows(),
      PROFILE,
      { season: SEASON, episode: 28 },
      new Map(),
      decoration(),
    );

    expect(first.rows.map((row) => row.id)).toEqual([910]);
    expect(first.rows[0]?.isPack).toBe(true);
    expect(first.rows[0]?.file).toBe(FILES[0]);
    expect(first.approvedCount).toBe(1);

    // Coverage did not price the row: the number is the one the title earned with no page at all.
    const titleOnly = buildPreview(rows(), PROFILE, { season: SEASON, episode: 1 });
    expect(first.rows[0]?.score).toBe(titleOnly.rows[0]?.score);

    expect(later.rows).toEqual([]);
    expect(later.approvedCount).toBe(0);
  });
});

/**
 * T18.4: the preview rebuilds each row's `RawRelease` from the stored `parsed` JSON, so the seal the
 * refresh scored with has to travel through that JSON or the preview prices the row 5 points lower.
 */
describe('T18.4 the preview keeps the seal the refresh scored with', () => {
  const TITLE = '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]';

  const sealed = (id: number, trusted: boolean): Release => ({
    ...release(id, TITLE, { seeders: 10 }),
    parsed: { ...parsedOf(TITLE), trusted } as unknown as Release['parsed'],
  });

  it('prices a stored `trusted: true` row with the profile seal and a plain row without it', () => {
    const dto = buildPreview([sealed(1, true), sealed(2, false)], PROFILE, {
      season: SEASON,
      episode: 1,
    });
    const byId = new Map(dto.rows.map((row) => [row.id, row]));

    expect(byId.get(1)?.score).toBe((byId.get(2)?.score ?? 0) + PROFILE.weights.trusted);
    expect(byId.get(1)?.reasons).toContain('trusted');
    expect(byId.get(2)?.reasons).not.toContain('trusted');
  });
});

/**
 * T18.3: level 1 reads the season label as continuity when the tracked total is known. Without it
 * the label-only gate must stay exactly where T9.15 left it.
 */
describe('T18.3 level one reads an absolute run as continuity', () => {
  const INUYASHA = mergeScoreProfile(DEFAULT_SCORE_PROFILE, { aliases: ['Inuyasha'] });
  const CONTINUATION = '[Reza] Inuyasha S2 (028-054) [1080p][PT-BR]';
  const RESTARTED = '[Reza] Inuyasha S2 (01-27) [1080p][PT-BR]';

  const rows = (): Release[] => [
    release(1, CONTINUATION, { seeders: 10 }),
    release(2, RESTARTED, { seeders: 10 }),
  ];

  const verdicts = (context: Parameters<typeof previewLevelOne>[2]) =>
    new Map(previewLevelOne(rows(), INUYASHA, context).map((row) => [row.id, row.scored] as const));

  it('accepts the absolute run and rejects the restarted pack with the total', () => {
    const scored = verdicts({ season: 1, episode: 28, episodesTotal: 167 });

    expect(scored.get(1)).toMatchObject({ verdict: 'accepted', rejectedReason: null });
    expect(scored.get(1)?.reasons).toContain('season:absolute');
    expect(scored.get(1)?.reasons).not.toContain('season_mismatch');
    expect(scored.get(2)).toMatchObject({
      verdict: 'rejected',
      rejectedReason: 'season_mismatch',
    });
  });

  it('rejects both without episodesTotal', () => {
    const scored = verdicts({ season: 1, episode: 28 });

    for (const id of [1, 2]) {
      expect(scored.get(id)).toMatchObject({
        verdict: 'rejected',
        rejectedReason: 'season_mismatch',
      });
    }
  });
});

/**
 * Spec 63: the DBZ 1145 own-season rescue plus the walk continuing past the silent 1147 page. The
 * preview reads both eligible pages, ranks 1145 first on the tie, and never asks for a foreign
 * season's page.
 */
describe('spec 63: DBZ 1145 rescued and ranked first after the 1147 page', () => {
  const DBZ_PROFILE: SeriesScoreProfile = mergeScoreProfile(DEFAULT_SCORE_PROFILE, {
    aliases: ['Dragon Ball Z'],
  });
  const context = { season: 2, episode: 4, episodesTotal: 291 };
  const GUID_1145 = 'https://nyaa.si/view/1478354';
  const GUID_1147 = 'https://nyaa.si/view/2186298';
  const GUID_LATER = 'https://nyaa.si/view/9999003';
  const TITLE_1145 =
    '[iKaos] [SoM] Dragon Ball Z - S01 (001-039) v4 - [LEVEL SETS] Multi-Audio [Broadcast JPN+ENG+Ocean Dubs][1080p][x264][8bit]';
  const TITLE_1147 = '[King Cold] Dragon Ball Z 1-291 English Dub 1080p Bluray x265';
  const TITLE_LATER = '[Group] Dragon Ball Z S03E04 [1080p][x264]';

  const GUID_BY_ID: Record<number, string> = {
    1145: GUID_1145,
    1147: GUID_1147,
    1148: GUID_LATER,
  };

  const stored = (id: number, title: string, seeders: number): Release => ({
    ...release(id, title, { seeders, guid: GUID_BY_ID[id]! }),
    category: 'Anime - English-translated',
  });

  it('walks 1147 then 1145, ranks 1145 first at 53, and never asks for the later-season page', async () => {
    const rows = [
      stored(1145, TITLE_1145, 22),
      stored(1147, TITLE_1147, 11),
      stored(1148, TITLE_LATER, 30),
    ];
    const reader = fakeReader({
      [GUID_1147]: page(GUID_1147, [], 'English dub only, no subtitles.'),
      [GUID_1145]: page(GUID_1145, [], 'Subtitles: English'),
      [GUID_LATER]: page(GUID_LATER, [], 'Subtitles: English'),
    });

    const later = previewLevelOne(rows, DBZ_PROFILE, context).find((row) => row.id === 1148)!;
    expect(later.scored).toMatchObject({
      verdict: 'rejected',
      rejectedReason: 'season_mismatch',
    });

    const reading = await readPreviewPages({
      releases: rows,
      candidate: DBZ_PROFILE,
      context,
      service: reader.service,
      budget: 10,
    });
    const dto = buildPreview(rows, DBZ_PROFILE, context, reading.pages, reading.decoration);

    expect(reading.walk.pageReads).toBe(2);
    expect(reader.asked).toEqual([GUID_1147, GUID_1145]);
    expect(dto.rows.map((row) => row.id)).toEqual([1145, 1147]);
    expect(dto.rows[0]).toMatchObject({ id: 1145, score: 53 });
    expect(dto.rows[0]?.reasons).toEqual(
      expect.arrayContaining(['season:own', 'subs:eng', 'category:english', 'page_subs:en']),
    );
    expect(dto.rows[1]).toMatchObject({ id: 1147, score: 53 });
    expect(dto.rows[1]?.reasons.some((reason) => reason.startsWith('page_subs:'))).toBe(false);
  });
});
