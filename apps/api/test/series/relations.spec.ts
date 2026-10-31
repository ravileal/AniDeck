import request from 'supertest';
import { describe, expect, it } from 'vitest';

import type { Series } from '../../src/db/types.js';
import { mapAnimeMetadata } from '../../src/metadata/index.js';
import type { AnimeMetadata } from '../../src/metadata/index.js';
import { toSeriesDto } from '../../src/series/series.mapper.js';
import { AniListStub, YAGATE_RELATIONS, createSeriesTestApp } from './helpers.js';

/**
 * `GET /api/v1/series/:id` relations (task T9.3): AniList edges mapped to local navigation
 * targets, with `trackedSeriesId` resolved against the library and an outage degrading to `[]`.
 */

const SEQUEL_ID = 101574;
const PREQUEL_ID = 101572;

const sequel: AnimeMetadata = mapAnimeMetadata({
  id: SEQUEL_ID,
  idMal: 500001,
  title: { romaji: 'Yagate Kimi ni Naru: Saeki Sayaka ni Tsuite' },
  format: 'MOVIE',
  seasonYear: 2024,
  status: 'FINISHED',
});

/** Adds the relation-bearing Yagate entry plus the sequel that can be tracked locally. */
const anilistWithRelations = (): AniListStub => new AniListStub([YAGATE_RELATIONS, sequel]);

describe('SeriesService.get relations', () => {
  it('resolves a tracked sequel and leaves an untracked prequel with trackedSeriesId null', async () => {
    const app = await createSeriesTestApp({ anilist: anilistWithRelations() });

    try {
      await request(app.app.getHttpServer())
        .post('/api/v1/series')
        .send({ anilistId: YAGATE_RELATIONS.anilistId })
        .expect(201);
      await request(app.app.getHttpServer())
        .post('/api/v1/series')
        .send({ anilistId: SEQUEL_ID })
        .expect(201);

      const response = await request(app.app.getHttpServer()).get('/api/v1/series/1').expect(200);

      expect(response.body.relations).toEqual([
        {
          relationType: 'SEQUEL',
          anilistId: SEQUEL_ID,
          titleRomaji: 'Yagate Kimi ni Naru: Saeki Sayaka ni Tsuite',
          titleEnglish: null,
          format: 'MOVIE',
          year: 2024,
          coverImage: null,
          trackedSeriesId: 2,
        },
        {
          relationType: 'PREQUEL',
          anilistId: PREQUEL_ID,
          titleRomaji: 'Yagate Kimi ni Naru: Prologue',
          titleEnglish: 'Bloom Into You: Prologue',
          format: 'OVA',
          year: 2018,
          coverImage:
            'https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/nx101572-example.jpg',
          trackedSeriesId: null,
        },
      ]);
      expect(response.body.episodes).toHaveLength(13);
      expect(response.body).toMatchObject({ id: 1, titleRomaji: 'Yagate Kimi ni Naru' });
    } finally {
      await app.close();
    }
  });

  it('degrades to relations: [] when AniList fails, keeping episodes and the DTO intact', async () => {
    const anilist = anilistWithRelations();
    const app = await createSeriesTestApp({ anilist });

    try {
      await request(app.app.getHttpServer())
        .post('/api/v1/series')
        .send({ anilistId: YAGATE_RELATIONS.anilistId })
        .expect(201);

      anilist.failingIds.add(YAGATE_RELATIONS.anilistId);

      const response = await request(app.app.getHttpServer()).get('/api/v1/series/1').expect(200);

      expect(response.body.relations).toEqual([]);
      expect(response.body.episodes).toHaveLength(13);
      expect(response.body).toMatchObject({
        id: 1,
        anilistId: YAGATE_RELATIONS.anilistId,
        titleRomaji: 'Yagate Kimi ni Naru',
      });
    } finally {
      await app.close();
    }
  });
});

/** The measured `Shingeki no Kyojin` AniList synonym list (T9.3, 15 translations/abbreviations). */
const MEASURED_SYNONYMS = [
  'SnK',
  'AoT',
  'Ataque a los Titanes',
  'Ataque dos Titãs',
  "L'Attacco dei Giganti",
  'מתקפת הטיטאנים',
  '进击的巨人',
  "L'Attaque des Titans",
  'الهجوم على العمالقة',
  'ผ่าพิภพไททัน',
  'حمله به تایتان',
  'Ataque de Titãs',
  'Atak Tytanów',
  'Атака титанов',
  'Đại Chiến Titan',
];

const shingeki = (): Series => ({
  id: 3,
  anilistId: 16498,
  malId: 16498,
  titleRomaji: 'Shingeki no Kyojin',
  titleEnglish: 'Attack on Titan',
  titleNative: '進撃の巨人',
  synonyms: [...MEASURED_SYNONYMS],
  format: 'TV',
  year: 2013,
  episodesTotal: 25,
  rootFolder: '/animes/Shingeki no Kyojin',
  monitored: true,
  coverImage: null,
  createdAt: '2026-10-30T03:00:00.000Z',
});

describe('toSeriesDto synonyms', () => {
  it('keeps only the abbreviation/near-variant aliases of the measured list', () => {
    expect(toSeriesDto(shingeki()).synonyms).toEqual(['SnK', 'AoT']);
  });

  it('never mutates the persisted raw synonym list', () => {
    const series = shingeki();
    toSeriesDto(series);
    expect(series.synonyms).toEqual(MEASURED_SYNONYMS);
  });
});
