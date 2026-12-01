import type { IndexerId } from '@ravileal/anime-tracker-indexers';
import { Type } from 'class-transformer';
import { IsBoolean, IsInt, Min } from 'class-validator';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Release, Series } from '../../src/db/types.js';
import type {
  ReleaseSearchInput,
  ReleaseSearchOutcome,
} from '../../src/releases/releases.providers.js';
import { createValidationPipe } from '../../src/common/validation.js';
import type { SeriesTestApp } from '../series/helpers.js';
import { ReleaseSearchStub, createSeriesTestApp } from '../series/helpers.js';

/**
 * The three failure shapes the api actually answers (docs/contracts.md §Errors).
 *
 * The contract claimed every failure carries Nest's `{statusCode, error, message}`. It does not:
 * `new NotFoundException({ error: 'not_found' })` hands the object to `HttpException.createBody`,
 * which returns an object argument **verbatim**, so the body has one key and no `statusCode`. The
 * web therefore reads `body.error` as the code and then prints it as the message
 * (`apps/web/src/api/client/core.ts`), which is why the token shows up on screen.
 *
 * One route per family, exact key sets — `toMatchObject` would pass on the broken shape and that is
 * exactly the shape being pinned here.
 */

const SERIES_ID = 101_573;
const OTHER_HASH = 'ffffffffffffffffffffffffffffffffffffffff';

/** `{error}` alone: the family ~40 throw sites use. */
const OBJECT_TOKEN = ['error'];
/** Nest's own body for a string message: the reason is the message, the code is the phrase. */
const STRING_MESSAGE = ['error', 'message', 'statusCode'];
/** The scoring routes answer the token plus both copies of the array. */
const SCORING_ARRAY = ['error', 'errors', 'message'];

/** A feed where every adapter failed, which is the only thing that makes a 502. */
class DownSearch extends ReleaseSearchStub {
  override async search(input: ReleaseSearchInput): Promise<ReleaseSearchOutcome[]> {
    this.calls.push(input);
    return [{ indexer: 'nyaa' as IndexerId, releases: [], error: new Error('nyaa is down') }];
  }
}

/** A DTO the pipe rejects, so the pipe's own envelope can be read (it needs an explicit metatype). */
class ProbeDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  id!: number;

  @IsBoolean()
  flag!: boolean;
}

const keysOf = (body: unknown): string[] => Object.keys(body as Record<string, unknown>).sort();

let app: SeriesTestApp;
let series: Series;

beforeAll(async () => {
  app = await createSeriesTestApp({ releaseSearch: new DownSearch() });
  series = await app.db.series.create({
    anilistId: SERIES_ID,
    titleRomaji: 'Yagate Kimi ni Naru',
    format: 'TV',
    rootFolder: '/library/Yagate Kimi ni Naru',
    episodesTotal: 13,
    monitored: true,
  });
});

afterAll(async () => {
  await app.close();
});

const http = () => request(app.app.getHttpServer());

const seedRelease = async (episode: number, hash: string, guid: string): Promise<Release> => {
  const [release] = await app.db.releases.insertMany([
    {
      seriesId: series.id,
      indexer: 'nyaa',
      title: `[SubsPlease] Yagate Kimi ni Naru - ${String(episode).padStart(2, '0')} (1080p)`,
      guid,
      infoHash: hash,
      size: 1_234_567_890,
      seeders: 42,
      category: 'Anime - English-translated',
      parsed: { resolution: '1080p', season: 1, episodes: [episode], subs: 'eng' },
      score: 55,
      verdict: 'accepted',
      reasons: ['resolution_1080p'],
    },
  ]);
  if (release === undefined) throw new Error('seeding a release returned no row');
  return release;
};

describe('error envelope — object token', () => {
  it('answers the token alone, without the statusCode the contract promises', async () => {
    const response = await http().get('/api/v1/series/424242').expect(404);

    expect(keysOf(response.body)).toEqual(OBJECT_TOKEN);
    expect(response.body).toEqual({ error: 'not_found' });
  });

  it('answers one key for an unknown queue item, with the token each route chose', async () => {
    // Two routes over the same id, two tokens: the detail route answers `not_found`, the history
    // route answers `queue_item_not_found`. Both are one-key bodies; the spelling is not shared.
    const unknown = '6f1c0d3e-2b4a-4a6f-9c1e-0d9b8a7c6b5a';

    const detail = await http().get(`/api/v1/queue/${unknown}`).expect(404);
    expect(keysOf(detail.body)).toEqual(OBJECT_TOKEN);
    expect(detail.body).toEqual({ error: 'not_found' });

    const history = await http().get(`/api/v1/queue/${unknown}/history`).expect(404);
    expect(keysOf(history.body)).toEqual(OBJECT_TOKEN);
    expect(history.body).toEqual({ error: 'queue_item_not_found' });
  });
});

describe('error envelope — string message', () => {
  it("answers Nest's three keys when a query parameter is rejected", async () => {
    const response = await http().get('/api/v1/series?monitored=yes').expect(400);

    expect(keysOf(response.body)).toEqual(STRING_MESSAGE);
    expect(response.body).toEqual({
      statusCode: 400,
      error: 'Bad Request',
      message: 'monitored must be true or false',
    });
  });

  it("answers Nest's three keys for a path segment the pipe refuses", async () => {
    const response = await http().get('/api/v1/series/abc').expect(400);

    expect(keysOf(response.body)).toEqual(STRING_MESSAGE);
    expect(response.body).toEqual({
      statusCode: 400,
      error: 'Bad Request',
      message: 'Validation failed (numeric string is expected)',
    });
  });

  it('carries no machine token: the reason lives only in the message (known gap)', async () => {
    // What the web sees: `code` becomes `bad_request` (Nest's phrase, not the reason) and the
    // message — an English developer sentence — is what the screen has to print. Pinned as today's
    // behaviour, not as the contract; fixing it is a route-by-route change, not a doc change.
    const response = await http().get('/api/v1/series?monitored=yes').expect(400);
    const body = response.body as Record<string, unknown>;

    expect(body['error']).toBe('Bad Request');
    expect(body['code']).toBeUndefined();
    expect(body['message']).toBe('monitored must be true or false');
  });
});

describe('error envelope — validation arrays', () => {
  it('answers the scoring token with both copies of the array', async () => {
    const response = await http()
      .patch(`/api/v1/series/${series.id}/scoring`)
      .send({ preferPtbr: 'not-a-boolean' })
      .expect(400);

    expect(keysOf(response.body)).toEqual(SCORING_ARRAY);
    const body = response.body as { error: string; message: string[]; errors: string[] };
    expect(body.error).toBe('invalid_score_profile');
    expect(body.message).toEqual(['preferPtbr:expected_boolean']);
    expect(body.errors).toEqual(body.message);
  });

  it("answers the pipe's own envelope when a DTO fails validation", async () => {
    // The third family's canonical shape. It is asserted through the pipe because the vitest
    // pipeline cannot emit `design:paramtypes`, so no `@Body() DTO` route validates under test
    // (apps/api/vitest.config.ts); in production every such route answers exactly this body.
    const pipe = createValidationPipe();
    const failure = await pipe
      .transform({ id: 0, flag: 'yes' }, { type: 'body', metatype: ProbeDto })
      .catch((error: unknown) => error);

    const body = (failure as { getResponse(): unknown }).getResponse();
    expect(keysOf(body)).toEqual(STRING_MESSAGE);
    expect(body).toMatchObject({ statusCode: 400, error: 'Bad Request' });
    expect((body as { message: unknown }).message).toEqual(
      expect.arrayContaining([expect.stringContaining('id')]),
    );
  });
});

describe('error envelope — the extras some routes add', () => {
  it('names every indexer that failed on indexers_unavailable', async () => {
    const response = await http().get(`/api/v1/series/${series.id}/releases?episode=1`).expect(502);

    expect(keysOf(response.body)).toEqual(['error', 'indexers']);
    expect(response.body).toEqual({ error: 'indexers_unavailable', indexers: ['nyaa'] });
  });

  it('names the live download on already_active', async () => {
    const live = await seedRelease(3, '0123456789abcdef0123456789abcdef01234567', 'nyaa:live');
    const other = await seedRelease(3, OTHER_HASH, 'nyaa:other');
    const row = await app.db.queue.create({
      seriesId: series.id,
      releaseId: live.id,
      season: 1,
      episodes: [3],
      magnet: `magnet:?xt=urn:btih:${String(live.infoHash)}`,
      torrentUrl: null,
      infoHash: live.infoHash,
    });
    await app.db.queue.transition(row.id, 'published');

    const response = await http()
      .post('/api/v1/queue')
      .send({ releaseId: other.id, season: 1, episodes: [3] })
      .expect(409);

    expect(keysOf(response.body)).toEqual(['downloadId', 'episode', 'error', 'message', 'state']);
    expect(response.body).toEqual({
      error: 'already_active',
      downloadId: row.id,
      state: 'published',
      episode: 3,
      message: 'episode 3 is already published',
    });
  });
});
