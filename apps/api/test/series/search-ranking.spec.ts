import { normalizeTitle } from '@ravileal/anime-tracker-indexers';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { AnimeMetadata } from '../../src/metadata/index.js';
import { titleAliases } from '../../src/metadata/index.js';
import type { SeriesTestApp } from './helpers.js';
import { AniListStub, createSeriesTestApp } from './helpers.js';

/**
 * `GET /api/v1/metadata/search` ranked by word prefix (T48 on the server).
 *
 * The measured defect: `ble` and `shi` answered `[]` and `naru` answered *Ane Naru Mono* while the
 * user was typing *Naruto*, because the ranking priced only whole words. These specs boot the real
 * `AppModule` — real controller, real ranker, real `searchTitles` `LIKE` on the in-memory database —
 * and let the stubbed AniList answer the way its own `search:` does: only what a fixed page of
 * AniList entries literally contains. Nothing here fabricates the route's answer, so the ordering
 * asserted below is the ordering the route produces.
 */

const openApps: SeriesTestApp[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const anime = (
  overrides: Partial<AnimeMetadata> & Pick<AnimeMetadata, 'anilistId' | 'titleRomaji'>,
): AnimeMetadata => ({
  malId: null,
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: null,
  episodesTotal: null,
  status: null,
  coverImage: null,
  bannerImage: null,
  genres: [],
  studios: [],
  averageScore: null,
  description: null,
  airDates: {},
  relations: [],
  ...overrides,
});

const BLEACH = anime({ anilistId: 269, titleRomaji: 'Bleach', titleEnglish: 'Bleach' });
const SHINGEKI = anime({
  anilistId: 16_498,
  titleRomaji: 'Shingeki no Kyojin',
  titleEnglish: 'Attack on Titan',
  synonyms: ['AoT'],
});
const NARUTO = anime({ anilistId: 20, titleRomaji: 'Naruto', titleEnglish: 'Naruto' });
const ONE_PIECE = anime({ anilistId: 21, titleRomaji: 'One Piece', titleEnglish: 'One Piece' });
const YAGATE = anime({
  anilistId: 101_573,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
});

/** The entries the tracker already holds: the local half of the search. */
const TRACKED: AnimeMetadata[] = [BLEACH, SHINGEKI, NARUTO, ONE_PIECE, YAGATE];

/**
 * AniList answers only what its own index contains, so the stub keeps a page of entries and returns
 * the ones a title field literally contains — the one measured behaviour it has to reproduce is that
 * `naru` answers *Ane Naru Mono* and never *Naruto*.
 */
const ANILIST_PAGE: AnimeMetadata[] = [
  anime({ anilistId: 109_979, titleRomaji: 'Ane Naru Mono' }),
  anime({ anilistId: 116_674, titleRomaji: 'Bleach: Thousand-Year Blood War' }),
];

class PagedAniListStub extends AniListStub {
  constructor(private readonly page: AnimeMetadata[]) {
    super([...TRACKED, ...page]);
  }

  async search(query: string, limit = 10): Promise<AnimeMetadata[]> {
    this.searchCalls.push({ query, limit });
    const term = normalizeTitle(query);
    if (term === '') return [];
    return this.page
      .filter((entry) => titleAliases(entry).some((alias) => normalizeTitle(alias).includes(term)))
      .slice(0, limit);
  }
}

/** Boot the real app and track the five shows, so `searchTitles` has rows to rank. */
const bootTracked = async (): Promise<SeriesTestApp> => {
  const anilist = new PagedAniListStub(ANILIST_PAGE);
  const app = await createSeriesTestApp({ anilist });
  openApps.push(app);
  for (const entry of TRACKED) {
    await request(app.app.getHttpServer())
      .post('/api/v1/series')
      .send({ anilistId: entry.anilistId })
      .expect(201);
  }
  return app;
};

const search = async (app: SeriesTestApp, q: string): Promise<string[]> => {
  const response = await request(app.app.getHttpServer())
    .get('/api/v1/metadata/search')
    .query({ q })
    .expect(200);
  return response.body.map((entry: AnimeMetadata) => entry.titleRomaji);
};

describe('GET /api/v1/metadata/search — word prefixes', () => {
  it('answers `ble` with Bleach, ahead of the sequel title AniList also returned', async () => {
    const app = await bootTracked();
    const titles = await search(app, 'ble');
    expect(titles[0]).toBe('Bleach');
    // AniList's page also carries *Bleach: Thousand-Year Blood War*; the shorter title the prefix
    // covers the most still ranks first, and nothing unrelated is kept.
    expect(titles).toEqual(['Bleach', 'Bleach: Thousand-Year Blood War']);
  });

  it('answers `shi` with Shingeki no Kyojin', async () => {
    const app = await bootTracked();
    expect(await search(app, 'shi')).toContain('Shingeki no Kyojin');
  });

  it('ranks Naruto above the AniList answer Ane Naru Mono for `naru`', async () => {
    const app = await bootTracked();
    const titles = await search(app, 'naru');

    expect(titles[0]).toBe('Naruto');
    expect(titles).toContain('Ane Naru Mono');
  });

  it('keeps the multi-word query `one pie` answering One Piece', async () => {
    const app = await bootTracked();
    expect(await search(app, 'one pie')).toContain('One Piece');
  });

  it('keeps a whole title answering itself', async () => {
    const app = await bootTracked();
    expect(await search(app, 'yagate')).toContain('Yagate Kimi ni Naru');
  });
});
