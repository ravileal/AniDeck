import { describe, expect, it } from 'vitest';
import type { RawRelease, ReleaseDescription } from '@ravileal/anime-tracker-indexers';
import type { DatabaseContext } from '../db/index.js';
import type {
  EpisodeRepository,
  ReleaseRepository,
  SeriesRepository,
  SettingsRepository,
} from '../db/ports.js';
import type { NewRelease, ParsedReleaseData, Release, Series } from '../db/types.js';
import type { ReleaseSearchOutcome, ReleaseSearchPort } from './releases.providers.js';
import { PACK_FILE_FETCH_LIMIT, ReleasesService, dedupeReleases } from './releases.service.js';
import type { ReleaseDescriptionsService } from './release-descriptions.service.js';
import { CoverageReader } from './releases.coverage.read.js';
import { ReleaseFeed } from './releases.feed.js';
import { ReleaseProfiles } from './releases.profile.js';
import { ReleaseRefresher } from './releases.refresh.js';
import { ReleaseRepricer } from './releases.reprice.js';

/**
 * T20.1 — the releases read names the file a pack would fetch.
 *
 * The decoration is a read of the stored rows plus the description cache: only multi-episode rows
 * are asked, the budget is five uncached pages per request, and a page nobody read is `null`.
 */

const SERIES_ID = 7;
const FETCHED_AT = '2026-10-30T03:00:00.000Z';

const seriesRow = (overrides: Partial<Series> = {}): Series => ({
  id: SERIES_ID,
  anilistId: 104103,
  malId: 114417,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  rootFolder: '/animes/Yagate Kimi ni Naru',
  monitored: true,
  autoDownload: false,
  coverImage: null,
  seasonIndex: 1,
  scoreProfile: null,
  airingStatus: 'FINISHED',
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  createdAt: '2026-10-30T03:00:00.000Z',
  ...overrides,
});

let nextReleaseId = 1;

const parsedShape = (overrides: Partial<ParsedReleaseData> = {}): ParsedReleaseData =>
  ({
    resolution: '1080p',
    source: 'BD',
    codec: null,
    audio: ['jpn'],
    group: 'BD_SUBS',
    season: 1,
    episodes: [1, 2, 3],
    isSeasonPack: true,
    isBatch: false,
    version: 1,
    subs: 'ptbr',
    confidence: 0.9,
    ...overrides,
  }) as ParsedReleaseData;

const releaseRow = (overrides: Partial<Release> = {}): Release => ({
  id: nextReleaseId++,
  seriesId: SERIES_ID,
  indexer: 'nyaa',
  title: 'Yagate Kimi ni Naru [BD_SUBS][1080p]',
  guid: `https://nyaa.si/view/${nextReleaseId}`,
  infoHash: null,
  size: 13_000_000_000,
  seeders: 10,
  category: '1_2',
  parsed: parsedShape(),
  score: 90,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: [],
  publishedAt: null,
  fetchedAt: FETCHED_AT,
  ...overrides,
});

const rawRelease = (overrides: Partial<RawRelease> = {}): RawRelease => ({
  indexer: 'nyaa',
  title: 'Yagate Kimi ni Naru [BD_SUBS][1080p]',
  guid: 'https://nyaa.si/view/1',
  link: '',
  torrentUrl: null,
  infoHash: null,
  size: 1_000_000_000,
  seeders: 7,
  leechers: null,
  category: null,
  trusted: false,
  publishedAt: null,
  raw: {},
  ...overrides,
});

/** The shape the page helper builds: a name with the size the page prints (T22.2). */
interface PageFile {
  readonly name: string;
  readonly size: number | null;
}

const page = (url: string, files: readonly (string | PageFile)[]): ReleaseDescription => {
  const fileSizes: Record<string, number> = {};
  for (const file of files) {
    if (typeof file !== 'string' && file.size !== null) fileSizes[file.name] = file.size;
  }
  return {
    url,
    text: '',
    files: files.map((file) => (typeof file === 'string' ? file : file.name)),
    fileSizes,
  };
};

interface DescribeCall {
  urls: string[];
  maxFetches: number | undefined;
}

interface Wired {
  readonly series: SeriesRepository;
  readonly repository: ReleaseRepository;
  readonly descriptions: ReleaseDescriptionsService;
  /** The search port of the refresh; an empty port answers every call with nothing. */
  readonly search?: ReleaseSearchPort;
}

/**
 * The service wired to the pipeline modules it delegates to. Each case builds only the fakes it
 * needs; the profile reader answers the defaults, like a settings row that was never written.
 */
const wire = ({ series, repository, descriptions, search }: Wired): ReleasesService => {
  const profiles = new ReleaseProfiles(
    { get: async () => null } as unknown as SettingsRepository,
    { readStoredScoreProfile: async () => null } as unknown as DatabaseContext,
  );
  const repricer = new ReleaseRepricer(repository, descriptions);
  return new ReleasesService(
    series,
    profiles,
    new ReleaseRefresher(search ?? ({} as ReleaseSearchPort), repository, descriptions),
    new ReleaseFeed(repository, repricer, descriptions),
    new CoverageReader({} as unknown as EpisodeRepository, repository, repricer, profiles),
  );
};

const buildService = (
  releases: Release[],
  pages: ReadonlyMap<string, ReleaseDescription>,
): { service: ReleasesService; calls: DescribeCall[] } => {
  const calls: DescribeCall[] = [];
  const descriptions = {
    describe: async (
      candidates: readonly { url: string }[],
      options: { maxFetches?: number } = {},
    ) => {
      calls.push({
        urls: candidates.map((candidate) => candidate.url),
        maxFetches: options.maxFetches,
      });
      // Mirror the real service's cap: cached pages answer, only the budget is fetched from the
      // network. The fake has no cache, so the budget alone decides what answers.
      const budget = Math.max(0, options.maxFetches ?? candidates.length);
      const answered = new Map<string, ReleaseDescription>();
      for (const candidate of candidates.slice(0, budget)) {
        const found = pages.get(candidate.url);
        if (found !== undefined) answered.set(candidate.url, found);
      }
      return {
        descriptions: answered,
        stats: {
          fetched: answered.size,
          cached: 0,
          failed: 0,
          skipped: candidates.length - answered.size,
          elapsedMs: 0,
        },
      };
    },
  } as unknown as ReleaseDescriptionsService;

  const series = {
    findById: async (id: number) => (id === SERIES_ID ? seriesRow() : null),
  } as unknown as SeriesRepository;
  const repository = {
    listBySeries: async () => releases,
    updatePrice: async () => 0,
  } as unknown as ReleaseRepository;
  const service = wire({ series, repository, descriptions });

  return { service, calls };
};

const packFiles = (count: number): PageFile[] =>
  Array.from({ length: count }, (_unused, index) => ({
    name: `[BD_SUBS] Yagate Kimi ni Naru - S01E${String(index + 1).padStart(2, '0')} [1080p].mkv`,
    size: 322_122_547 + index,
  }));

describe('ReleasesService — the pack file a row would fetch (T20.1)', () => {
  it('answers the file that matches the episode for a 13-file pack', async () => {
    const release = releaseRow({ guid: 'https://nyaa.si/view/13' });
    const { service } = buildService(
      [release],
      new Map([[release.guid, page(release.guid, packFiles(13))]]),
    );

    const rows = await service.list(SERIES_ID, { season: 1, episode: 3, refresh: false });

    expect(rows).toHaveLength(1);
    expect(rows[0]?.file).toBe('[BD_SUBS] Yagate Kimi ni Naru - S01E03 [1080p].mkv');
  });

  it('answers null when the page names two files for the same episode', async () => {
    const release = releaseRow({ guid: 'https://nyaa.si/view/ambiguous' });
    const { service } = buildService(
      [release],
      new Map([
        [
          release.guid,
          page(release.guid, [
            '[BD_SUBS] Yagate Kimi ni Naru - S01E03 [1080p].mkv',
            '[BD_SUBS] Yagate Kimi ni Naru - S01E03 [1080p][v2].mkv',
          ]),
        ],
      ]),
    );

    const rows = await service.list(SERIES_ID, { season: 1, episode: 3, refresh: false });

    expect(rows[0]?.file).toBeNull();
  });

  it('reads at most PACK_FILE_FETCH_LIMIT uncached pages per request', async () => {
    const releases = Array.from({ length: 8 }, (_unused, index) =>
      releaseRow({
        id: 100 + index,
        guid: `https://nyaa.si/view/pack-${index}`,
      }),
    );
    const pages = new Map(
      releases.map((release) => [release.guid, page(release.guid, packFiles(13))]),
    );
    const { service, calls } = buildService(releases, pages);

    const rows = await service.list(SERIES_ID, { season: 1, episode: 3, refresh: false });

    const decoration = calls.find((call) => call.maxFetches === PACK_FILE_FETCH_LIMIT);
    expect(PACK_FILE_FETCH_LIMIT).toBe(5);
    expect(decoration?.urls).toHaveLength(8);
    expect(rows.filter((row) => row.file !== null)).toHaveLength(PACK_FILE_FETCH_LIMIT);
    expect(rows.filter((row) => row.file === null)).toHaveLength(3);
  });

  it('answers null everywhere on a series-level read with no episode in the query', async () => {
    const release = releaseRow({ guid: 'https://nyaa.si/view/series-level' });
    const { service, calls } = buildService(
      [release],
      new Map([[release.guid, page(release.guid, packFiles(13))]]),
    );

    const rows = await service.list(SERIES_ID, { season: 1, refresh: false });

    expect(rows[0]?.file).toBeNull();
    expect(calls.some((call) => call.maxFetches === PACK_FILE_FETCH_LIMIT)).toBe(false);
  });

  it('leaves a single-episode row null without asking for its page', async () => {
    const release = releaseRow({
      guid: 'https://nyaa.si/view/single',
      parsed: parsedShape({ episodes: [3], isSeasonPack: false }),
    });
    const { service, calls } = buildService(
      [release],
      new Map([[release.guid, page(release.guid, packFiles(13))]]),
    );

    const rows = await service.list(SERIES_ID, { season: 1, episode: 3, refresh: false });

    expect(rows[0]?.file).toBeNull();
    expect(calls.some((call) => call.maxFetches === PACK_FILE_FETCH_LIMIT)).toBe(false);
  });

  it('answers the size of the file a pack would fetch', async () => {
    const release = releaseRow({ guid: 'https://nyaa.si/view/sized', size: 13_000_000_000 });
    const files = packFiles(13);
    const { service } = buildService(
      [release],
      new Map([[release.guid, page(release.guid, files)]]),
    );

    const rows = await service.list(SERIES_ID, { season: 1, episode: 3, refresh: false });

    expect(rows[0]?.file).toBe('[BD_SUBS] Yagate Kimi ni Naru - S01E03 [1080p].mkv');
    expect(rows[0]?.fileSize).toBe(322_122_549);
    // The pack total stays the pack's own fact; it is never used as the file's size.
    expect(rows[0]?.size).toBe(13_000_000_000);
  });

  it('answers no file size when the page lists none', async () => {
    const release = releaseRow({ guid: 'https://nyaa.si/view/unsized' });
    const names = packFiles(13).map((file) => file.name);
    const { service } = buildService(
      [release],
      new Map([[release.guid, page(release.guid, names)]]),
    );

    const rows = await service.list(SERIES_ID, { season: 1, episode: 3, refresh: false });

    expect(rows[0]?.file).toBe('[BD_SUBS] Yagate Kimi ni Naru - S01E03 [1080p].mkv');
    expect(rows[0]?.fileSize).toBeNull();
  });
});

/**
 * T23.1 — the served list, not the table. A release the indexer reported with zero seeders is kept
 * (it is evidence of what the feed said, and the queue may still point at it) but never offered:
 * the read filter drops it after both the stored read and the `refresh=true` read.
 */
describe('ReleasesService — a dead row is stored but never served (T23.1)', () => {
  const episodeRow = (id: number, seeders: number | null, title: string): Release =>
    releaseRow({
      id,
      title,
      guid: `https://nyaa.si/view/episode-${id}`,
      seeders,
      parsed: parsedShape({ episodes: [3], isSeasonPack: false }),
    });

  const build = (
    rows: Release[],
    feed?: readonly RawRelease[],
  ): { service: ReleasesService; stored: Release[]; upserts: NewRelease[][] } => {
    const stored = [...rows];
    const upserts: NewRelease[][] = [];
    let nextId = 900;

    const repository = {
      listBySeries: async () => [...stored],
      updatePrice: async () => 0,
      upsertMany: async (inputs: NewRelease[]) => {
        upserts.push(inputs);
        const written = inputs.map((input) =>
          releaseRow({
            id: (nextId += 1),
            title: input.title,
            guid: input.guid,
            // Verbatim, exactly like the repository: a null count is stored as null (T23.1).
            seeders: input.seeders ?? null,
            parsed: input.parsed ?? parsedShape(),
            score: input.score ?? 0,
            verdict: input.verdict ?? 'accepted',
            rejectedReason: input.rejectedReason ?? null,
            reasons: input.reasons ?? [],
          }),
        );
        stored.push(...written);
        return written;
      },
    } as unknown as ReleaseRepository;

    const search =
      feed === undefined
        ? ({} as ReleaseSearchPort)
        : ({
            search: async (): Promise<ReleaseSearchOutcome[]> => [
              { indexer: 'nyaa', releases: feed, error: null },
            ],
          } as unknown as ReleaseSearchPort);

    const descriptions = {
      describe: async () => ({
        descriptions: new Map(),
        stats: { fetched: 0, cached: 0, failed: 0, skipped: 0, elapsedMs: 0 },
      }),
    } as unknown as ReleaseDescriptionsService;

    const series = {
      findById: async (id: number) => (id === SERIES_ID ? seriesRow() : null),
    } as unknown as SeriesRepository;
    const service = wire({ series, repository, descriptions, search });

    return { service, stored, upserts };
  };

  it('drops a dead row from the stored read while the repository row survives', async () => {
    const dead = episodeRow(1, 0, '[SubsPlease] Yagate Kimi ni Naru - 03 [1080p][PT-BR]');
    const seeded = episodeRow(2, 12, '[SubsPlease] Yagate Kimi ni Naru - 03 [1080p][English Sub]');
    // Unknown is not dead: TokyoTosho's feed carries no count at all.
    const unknown = episodeRow(3, null, '[TokyoTosho] Yagate Kimi ni Naru - 03 [1080p]');

    const { service, stored } = build([dead, seeded, unknown]);
    const rows = await service.list(SERIES_ID, { season: 1, episode: 3, refresh: false });

    expect(rows.map((row) => row.id)).toEqual([2, 3]);
    expect(rows.find((row) => row.id === 3)?.seeders).toBeNull();
    // The table still holds it: this is a read rule, not a delete.
    expect(stored.map((row) => row.id)).toContain(1);
    expect(stored.find((row) => row.id === 1)?.seeders).toBe(0);
  });

  it('drops a dead row from the refresh read too, after persisting it verbatim', async () => {
    const feed: RawRelease[] = [
      {
        indexer: 'nyaa',
        title: '[SubsPlease] Yagate Kimi ni Naru - 03 [1080p][PT-BR]',
        guid: 'https://nyaa.si/view/feed-dead',
        link: '',
        torrentUrl: null,
        infoHash: null,
        size: 1_000_000_000,
        seeders: 0,
        leechers: null,
        category: null,
        trusted: false,
        publishedAt: null,
        raw: {},
      },
      {
        indexer: 'nyaa',
        title: '[SubsPlease] Yagate Kimi ni Naru - 03 [1080p][Multi-Sub]',
        guid: 'https://nyaa.si/view/feed-alive',
        link: '',
        torrentUrl: null,
        infoHash: null,
        size: 1_000_000_000,
        seeders: 7,
        leechers: null,
        category: null,
        trusted: false,
        publishedAt: null,
        raw: {},
      },
    ];

    const { service, stored, upserts } = build([], feed);
    const rows = await service.list(SERIES_ID, { season: 1, episode: 3, refresh: true });

    const persisted = (upserts[0] ?? []).find((row) => row.guid.includes('feed-dead'));
    expect(persisted?.seeders).toBe(0);
    expect(stored.some((row) => row.seeders === 0)).toBe(true);
    expect(rows.some((row) => row.seeders === 0)).toBe(false);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.guid).toBe('https://nyaa.si/view/feed-alive');
  });
});

/**
 * T32.1 — TokyoTosho now carries the torrent's real infohash (decoded from its magnet), so the same
 * torrent arriving from both indexers dedupes onto the Nyaa row instead of being stored twice.
 */
describe('dedupeReleases — a TokyoTosho row collapses onto the Nyaa row (T32.1)', () => {
  it('keeps the first row when both indexers carry the same infoHash', () => {
    const infoHash = 'a76e9227b424364e13c785fc8698b2fe4673edfd';
    const nyaa = rawRelease({
      indexer: 'nyaa',
      title: '[Asenshi+Honorifics] Yagate Kimi ni Naru - Volume 4 [BD 720p AAC] Patch.zip',
      guid: 'https://nyaa.si/view/1178472',
      infoHash,
    });
    const tokyotosho = rawRelease({
      indexer: 'tokyotosho',
      title: '[Asenshi+Honorifics] Yagate Kimi ni Naru - Volume 4 [BD 720p AAC] Patch [v2].zip',
      guid: 'https://www.tokyotosho.info/details.php?id=1370193',
      infoHash,
    });

    expect(dedupeReleases([nyaa, tokyotosho])).toEqual([nyaa]);

    const withoutHash = { ...tokyotosho, infoHash: null };
    expect(dedupeReleases([nyaa, withoutHash])).toEqual([nyaa, withoutHash]);
  });
});
