import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { createTestApp, missingWebDist } from './helpers.js';

/**
 * `GET /config` (docs/contracts.md): exactly the non-secret subset. The secret is present in the
 * environment on purpose — the assertion is that it never reaches the wire.
 */

const openApps: INestApplication[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

describe('GET /config', () => {
  it('returns the contract keys and values', async () => {
    const { app } = await createTestApp({
      env: {
        WEB_DIST: missingWebDist(),
        HUB_URL: 'http://hub:8095',
        LIBRARY_PATH: '/animes',
        DOWNLOADS_PATH: '/downloads',
        IMPORT_MODE: 'auto',
        HUB_SUBSCRIBER_SECRET: 'super-secret-value',
        APP_VERSION: 'v1.12.4',
      },
    });
    openApps.push(app);

    const response = await request(app.getHttpServer()).get('/config').expect(200);

    expect(response.body).toEqual({
      libraryPath: '/animes',
      downloadsPath: '/downloads',
      hubUrl: 'http://hub:8095',
      importMode: 'auto',
      version: '1.12.4',
      indexers: ['nyaa', 'tokyotosho'],
    });
  });

  it('reflects ANIME_INDEXERS instead of a hardcoded list', async () => {
    const { app } = await createTestApp({
      env: { WEB_DIST: missingWebDist(), ANIME_INDEXERS: 'tokyotosho' },
    });
    openApps.push(app);

    const response = await request(app.getHttpServer()).get('/config').expect(200);

    expect(response.body.indexers).toEqual(['tokyotosho']);
    expect(response.body.indexers).not.toContain('nyaa');
  });

  it('refuses to boot when ANIME_INDEXERS names an unknown indexer', async () => {
    await expect(
      createTestApp({ env: { WEB_DIST: missingWebDist(), ANIME_INDEXERS: 'prowlarr' } }),
    ).rejects.toThrow(/ANIME_INDEXERS/);
  });

  it('never leaks the subscriber secret, the logs token, the database path or any key outside the contract', async () => {
    const { app } = await createTestApp({
      env: {
        WEB_DIST: missingWebDist(),
        HUB_SUBSCRIBER_SECRET: 'super-secret-value',
        HUB_LOGS_TOKEN: 'logs-secret-value',
      },
    });
    openApps.push(app);

    const response = await request(app.getHttpServer()).get('/config').expect(200);

    expect(response.text).not.toContain('logs-secret-value');
    expect(response.text).not.toContain('hubLogsToken');

    expect(Object.keys(response.body).sort()).toEqual([
      'downloadsPath',
      'hubUrl',
      'importMode',
      'indexers',
      'libraryPath',
      'version',
    ]);
    expect(response.text).not.toContain('super-secret-value');
    expect(response.text).not.toContain('hubSubscriberSecret');
    expect(response.text).not.toContain('dbPath');
  });
});
