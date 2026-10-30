import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { SeriesTestApp } from './helpers.js';
import { AniListStub, createSeriesTestApp } from './helpers.js';

/** `GET /api/v1/metadata/search` (task T2.2): AniList passthrough, fixed page size of 10. */

const openApps: SeriesTestApp[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (options: Parameters<typeof createSeriesTestApp>[0] = {}) => {
  const app = await createSeriesTestApp(options);
  openApps.push(app);
  return app;
};

describe('GET /api/v1/metadata/search', () => {
  it('proxies the AniList search with a limit of 10', async () => {
    const anilist = new AniListStub();
    const { app } = await boot({ anilist });

    const response = await request(app.getHttpServer())
      .get('/api/v1/metadata/search')
      .query({ q: 'Yagate Kimi ni Naru' })
      .expect(200);

    expect(anilist.searchCalls).toEqual([{ query: 'Yagate Kimi ni Naru', limit: 10 }]);
    expect(response.body).toHaveLength(1);
    expect(response.body[0]).toMatchObject({
      anilistId: 101573,
      titleRomaji: 'Yagate Kimi ni Naru',
      episodesTotal: 13,
      format: 'TV',
    });
  });

  it('returns an empty list for a blank query', async () => {
    const { app } = await boot();

    const response = await request(app.getHttpServer())
      .get('/api/v1/metadata/search?q=')
      .expect(200);

    expect(response.body).toEqual([]);
  });
});
