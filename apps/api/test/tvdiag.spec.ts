import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { createTestApp, makeWebDist } from './helpers.js';

/**
 * `GET /__tvdiag` at the HTTP layer (front R).
 *
 * The shell and the app beacon their lifecycle here; the contract the TV depends on is "204, no
 * body, never the SPA document". The 200→204 distinction is not cosmetic: while the static ingress
 * owned the path it answered `index.html`, so every beacon looked healthy in the browser and left
 * no server-side trace.
 */

const openApps: INestApplication[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

describe('GET /__tvdiag', () => {
  it('answers 204 with an empty body instead of the SPA document', async () => {
    const { app } = await createTestApp({ env: { WEB_DIST: makeWebDist() } });
    openApps.push(app);

    const response = await request(app.getHttpServer())
      .get('/__tvdiag?stage=relaunch&event=webOSRelaunch&path=/tv')
      .expect(204);

    expect(response.text).toBe('');
    expect(response.text).not.toContain('<div id="root"></div>');
  });

  it('keeps the SPA fallback working for a normal route', async () => {
    const { app } = await createTestApp({ env: { WEB_DIST: makeWebDist() } });
    openApps.push(app);

    const response = await request(app.getHttpServer()).get('/library/42').expect(200);

    expect(response.text).toContain('<div id="root"></div>');
  });
});
