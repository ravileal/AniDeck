import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp } from './helpers.js';

/**
 * Cache policy of the single-ingress static handler (docs/contracts.md `GET /`).
 *
 * Two failures this pins, both invisible to `static.spec.ts`: the document served without a cache
 * policy, so a browser keeps a stale `index.html` (and therefore the old hashed bundle) after a
 * deploy; and a hashed asset answered with a conditional request or a `Range` the way a naive
 * handler would — either re-downloading an immutable file or returning the whole body to a player
 * asking for the first 100 bytes.
 *
 * The policy has one rule, and it is the reason the hashed file name exists: a URL whose bytes
 * change when the content changes may be cached forever, everything else must be revalidated.
 */

const BODY = `${'console.log("bundle");\n'.repeat(16)}`;
const ETAG_SHAPE = /^(W\/)?"[^"]+"$/;

let app: INestApplication;
let webDist: string;

beforeAll(async () => {
  webDist = mkdtempSync(join(tmpdir(), 'anime-tracker-static-cache-'));
  writeFileSync(
    join(webDist, 'index.html'),
    '<!doctype html><html><body><div id="root"></div></body></html>',
  );
  mkdirSync(join(webDist, 'assets'), { recursive: true });
  writeFileSync(join(webDist, 'assets', 'app-8f3c1d2e.js'), BODY);
  const booted = await createTestApp({ env: { WEB_DIST: webDist } });
  app = booted.app;
});

afterAll(async () => {
  await app.close();
});

const server = () => app.getHttpServer();

describe('static ingress — cache policy', () => {
  it('answers the document with no-cache and an ETag', async () => {
    const response = await request(server()).get('/').expect(200);

    expect(response.headers['cache-control']).toBe('no-cache');
    expect(response.headers['etag']).toMatch(ETAG_SHAPE);
  });

  it('answers a hashed asset with a long-lived immutable policy', async () => {
    const response = await request(server()).get('/assets/app-8f3c1d2e.js').expect(200);

    const policy = String(response.headers['cache-control']);
    expect(policy).toContain('immutable');
    expect(policy).toContain('max-age=31536000');
  });

  it('answers If-None-Match on a hashed asset with 304 and no body', async () => {
    const first = await request(server()).get('/assets/app-8f3c1d2e.js').expect(200);
    const etag = String(first.headers['etag']);

    const response = await request(server())
      .get('/assets/app-8f3c1d2e.js')
      .set('If-None-Match', etag)
      .expect(304);

    expect(response.headers['etag']).toBe(etag);
    expect(response.text ?? '').toBe('');
  });

  it('answers a Range request with 206, Content-Range and exactly 100 bytes', async () => {
    // superagent only assembles `.body` for JSON/text, and this is an `application/javascript`
    // 206 — collect the bytes ourselves so "exactly 100" is measured, not inferred.
    const response = await request(server())
      .get('/assets/app-8f3c1d2e.js')
      .set('Range', 'bytes=0-99')
      .buffer(true)
      .parse((stream, callback) => {
        const chunks: Buffer[] = [];
        stream.on('data', (chunk: Buffer) => chunks.push(chunk));
        stream.on('end', () => callback(null, Buffer.concat(chunks)));
      })
      .expect(206);

    expect(response.headers['content-range']).toBe(`bytes 0-99/${BODY.length}`);
    expect(response.headers['content-length']).toBe('100');
    expect((response.body as Buffer).toString()).toBe(BODY.slice(0, 100));
  });

  it('keeps a 404 for an unknown /assets/ path instead of falling back to the SPA', async () => {
    const response = await request(server()).get('/assets/missing-00000000.js').expect(404);

    expect(response.text).not.toContain('<div id="root"></div>');
  });
});
