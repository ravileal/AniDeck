import { HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { RequestMethod } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlayerPort, PlayerTorrent } from '../../src/player/player.port.js';
import type { SeriesTestApp } from '../series/helpers.js';
import { createSeriesTestApp } from '../series/helpers.js';

/**
 * The status every route answers on success, pinned twice over (docs/contracts.md §HTTP conventions).
 *
 * The web branches on the status: `POST …/watch` and `POST /queue` answer **202** when they created
 * work and **200** when nothing changed, and the TV screen reads that difference (`apps/web/src/api/tv/calls.ts`).
 * Nothing compared those numbers with what the controllers declare, so a removed `@HttpCode` or a
 * changed default was invisible until a screen misbehaved.
 *
 * Three sources, all cross-checked against the table below:
 *
 * 1. **Router metadata** — `@Controller`/`@Get`/`@HttpCode` as Nest itself read them, off the
 *    booted module (no handler runs to collect them);
 * 2. **The Express router** — the routes actually registered on the app, which is the only place a
 *    path the decorators do not declare could hide;
 * 3. **Two real calls** for the two routes whose status is computed at runtime.
 *
 * The table is written by hand on purpose: a generated table would only echo the decorators back.
 */

type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' | 'OPTIONS';

interface RouteRow {
  readonly method: HttpMethod;
  readonly path: string;
  /** Every success status; two entries mean the handler writes it (`response.status`). */
  readonly ok: readonly number[];
}

/** 200 / 201, both counted: the ones the api answers on success. */
const ROUTES: readonly RouteRow[] = [
  { method: 'GET', path: '/config', ok: [200] },
  // 200 healthy, 503 unhealthy when db/hub is down (computed by the handler).
  { method: 'GET', path: '/health', ok: [200, 503] },
  // Front R: the TV lifecycle beacon sink logs the query and answers empty.
  { method: 'GET', path: '/__tvdiag', ok: [204] },
  { method: 'POST', path: '/api/v1/airing/scan', ok: [200] },
  { method: 'POST', path: '/api/v1/episodes/:episodeId/progress', ok: [204] },
  { method: 'GET', path: '/api/v1/episodes/:episodeId/progress', ok: [200] },
  { method: 'GET', path: '/api/v1/episodes/:id/playback', ok: [200] },
  { method: 'POST', path: '/api/v1/events/airing.scan', ok: [200] },
  { method: 'POST', path: '/api/v1/events/download.completed', ok: [200] },
  { method: 'POST', path: '/api/v1/events/subtitle.status', ok: [200] },
  { method: 'POST', path: '/api/v1/events/torrent.watchdog.tick', ok: [200] },
  { method: 'POST', path: '/api/v1/events/translation-job', ok: [200] },
  { method: 'POST', path: '/api/v1/library/scan', ok: [200] },
  { method: 'GET', path: '/api/v1/logs', ok: [200] },
  { method: 'GET', path: '/api/v1/logs/export', ok: [200] },
  { method: 'GET', path: '/api/v1/logs/status', ok: [200] },
  { method: 'GET', path: '/api/v1/logs/stream', ok: [200] },
  { method: 'GET', path: '/api/v1/metadata/anilist/:id', ok: [200] },
  { method: 'GET', path: '/api/v1/metadata/search', ok: [200] },
  { method: 'GET', path: '/api/v1/metadata/season', ok: [200] },
  { method: 'GET', path: '/api/v1/queue', ok: [200] },
  // 202 fresh grab, 200 replay of the row already carrying the release.
  { method: 'POST', path: '/api/v1/queue', ok: [202, 200] },
  { method: 'POST', path: '/api/v1/queue/:id/cancel', ok: [202] },
  { method: 'POST', path: '/api/v1/queue/:id/episodes/:number/cancel', ok: [202] },
  { method: 'GET', path: '/api/v1/queue/:id', ok: [200] },
  { method: 'DELETE', path: '/api/v1/queue/:id', ok: [204] },
  { method: 'DELETE', path: '/api/v1/queue/:id/file', ok: [204] },
  { method: 'GET', path: '/api/v1/queue/:id/files', ok: [200] },
  { method: 'POST', path: '/api/v1/queue/:id/files', ok: [202] },
  { method: 'GET', path: '/api/v1/queue/:id/history', ok: [200] },
  { method: 'POST', path: '/api/v1/queue/:id/jump', ok: [200] },
  { method: 'POST', path: '/api/v1/queue/:id/pause', ok: [200] },
  { method: 'GET', path: '/api/v1/queue/:id/playback', ok: [200] },
  { method: 'POST', path: '/api/v1/queue/:id/resume', ok: [200] },
  { method: 'POST', path: '/api/v1/queue/:id/retry', ok: [202] },
  { method: 'POST', path: '/api/v1/queue/refresh', ok: [202] },
  { method: 'GET', path: '/api/v1/queue/stream', ok: [200] },
  { method: 'GET', path: '/api/v1/queue/swaps', ok: [200] },
  { method: 'DELETE', path: '/api/v1/scoring', ok: [204] },
  { method: 'GET', path: '/api/v1/scoring', ok: [200] },
  { method: 'PATCH', path: '/api/v1/scoring', ok: [200] },
  { method: 'POST', path: '/api/v1/scoring/preview', ok: [200] },
  { method: 'GET', path: '/api/v1/series', ok: [200] },
  { method: 'POST', path: '/api/v1/series', ok: [201] },
  { method: 'DELETE', path: '/api/v1/series/:id', ok: [200] },
  { method: 'GET', path: '/api/v1/series/:id', ok: [200] },
  { method: 'PATCH', path: '/api/v1/series/:id', ok: [200] },
  { method: 'POST', path: '/api/v1/series/:id/download-all', ok: [200] },
  { method: 'GET', path: '/api/v1/series/:id/episodes', ok: [200] },
  { method: 'PATCH', path: '/api/v1/series/:id/episodes/:season/:number', ok: [200] },
  { method: 'GET', path: '/api/v1/series/:id/episodes/:season/:number/download', ok: [200] },
  { method: 'DELETE', path: '/api/v1/series/:id/episodes/:season/:number/file', ok: [204] },
  // 202 when this call queued the download, 200 when the episode already plays / is in flight.
  { method: 'POST', path: '/api/v1/series/:id/episodes/:season/:number/watch', ok: [202, 200] },
  { method: 'POST', path: '/api/v1/series/:id/refresh', ok: [200] },
  { method: 'DELETE', path: '/api/v1/series/:id/scoring', ok: [204] },
  { method: 'GET', path: '/api/v1/series/:id/scoring', ok: [200] },
  { method: 'PATCH', path: '/api/v1/series/:id/scoring', ok: [200] },
  { method: 'POST', path: '/api/v1/series/:id/scoring/preview', ok: [200] },
  { method: 'POST', path: '/api/v1/series/refresh-metadata', ok: [200] },
  { method: 'GET', path: '/api/v1/series/:seriesId/releases', ok: [200] },
  { method: 'GET', path: '/api/v1/series/:seriesId/releases/coverage', ok: [200] },
  { method: 'POST', path: '/api/v1/translator/cues', ok: [200] },
  { method: 'OPTIONS', path: '/api/v1/translator/cues', ok: [204] },
];

/** Nest's own default when a handler declares no `@HttpCode` (only POST differs). */
const DEFAULT_STATUS: Readonly<Record<HttpMethod, number>> = {
  GET: 200,
  POST: 201,
  PATCH: 200,
  PUT: 200,
  DELETE: 200,
  OPTIONS: 200,
};

const METHOD_NAME: Readonly<Record<number, HttpMethod>> = {
  [RequestMethod.GET]: 'GET',
  [RequestMethod.POST]: 'POST',
  [RequestMethod.PATCH]: 'PATCH',
  [RequestMethod.PUT]: 'PUT',
  [RequestMethod.DELETE]: 'DELETE',
  [RequestMethod.OPTIONS]: 'OPTIONS',
};

interface RegisteredRoute {
  readonly method: HttpMethod;
  readonly path: string;
  /** `@HttpCode(...)`, or `undefined` when Nest's per-method default applies. */
  readonly declared: number | undefined;
  readonly handler: string;
}

const joinPath = (prefix: string, path: string): string => {
  const joined = `/${[prefix, path].filter((part) => part !== '' && part !== '/').join('/')}`;
  return joined.replace(/\/{2,}/g, '/');
};

/** Prototype chain of a controller instance, so an inherited `@Post()` is not missed. */
const prototypeChain = (instance: object): object[] => {
  const chain: object[] = [];
  let current = Object.getPrototypeOf(instance) as object | null;
  while (current !== null && current !== Object.prototype) {
    chain.push(current);
    current = Object.getPrototypeOf(current) as object | null;
  }
  return chain;
};

/** One controller instance's routes, as the decorators left them. */
const routesOf = (instance: object): RegisteredRoute[] => {
  const prefix = Reflect.getMetadata(PATH_METADATA, instance.constructor) as unknown;
  if (typeof prefix !== 'string')
    throw new Error(`${instance.constructor.name} has no @Controller`);
  const routes: RegisteredRoute[] = [];
  const seen = new Set<string>();

  for (const proto of prototypeChain(instance)) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (name === 'constructor' || seen.has(name)) continue;
      seen.add(name);
      const handler = (proto as Record<string, unknown>)[name];
      if (typeof handler !== 'function') continue;
      const segment = Reflect.getMetadata(PATH_METADATA, handler) as unknown;
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as unknown;
      if (typeof segment !== 'string' || typeof method !== 'number') continue;
      const named = METHOD_NAME[method];
      if (named === undefined) continue;
      routes.push({
        method: named,
        path: joinPath(prefix, segment),
        declared: Reflect.getMetadata(HTTP_CODE_METADATA, handler) as number | undefined,
        handler: name,
      });
    }
  }
  return routes;
};

/** Every route the booted module registered, read from Nest's metadata. */
const registeredRoutes = (app: SeriesTestApp): RegisteredRoute[] => {
  const modules = app.app.get(ModulesContainer, { strict: false });
  const routes: RegisteredRoute[] = [];
  for (const module of modules.values()) {
    for (const wrapper of module.controllers.values()) {
      if (wrapper.instance !== null) routes.push(...routesOf(wrapper.instance as object));
    }
  }
  return routes;
};

/** The routes Express actually answers, minus the SPA fallback the static ingress owns. */
const expressRoutes = (app: SeriesTestApp): string[] => {
  const express = app.app.getHttpAdapter().getInstance() as unknown as {
    router: { stack: { route?: { path: string; methods: Record<string, boolean> } }[] };
  };
  const routes: string[] = [];
  for (const layer of express.router.stack) {
    if (layer.route === undefined) continue;
    const { path } = layer.route;
    if (path.includes('*')) continue;
    for (const [method, present] of Object.entries(layer.route.methods)) {
      if (present) routes.push(`${method.toUpperCase()} ${path}`);
    }
  }
  return routes.sort();
};

const keyOf = (route: { method: string; path: string }): string => `${route.method} ${route.path}`;

/** A player that answers every probe: the 200 branch must not depend on the stack being up. */
class FakePlayer implements PlayerPort {
  async listTorrents(): Promise<PlayerTorrent[]> {
    return [];
  }

  async addTorrent(): Promise<boolean> {
    return true;
  }

  async subtitleInfo(): Promise<{ tracks: never[]; ptbr: boolean; source: 'none' }> {
    return { tracks: [], ptbr: false, source: 'none' };
  }

  async localSubtitleInfo(): Promise<{ tracks: never[]; ptbr: boolean; source: 'none' }> {
    return { tracks: [], ptbr: false, source: 'none' };
  }

  async enableLiveTranslation(): Promise<null> {
    return null;
  }

  async stopLibrarySession(): Promise<boolean> {
    return true;
  }
}

let app: SeriesTestApp;

beforeAll(async () => {
  app = await createSeriesTestApp({ playerEnabled: true, player: new FakePlayer() });
});

afterAll(async () => {
  await app.close();
});

const http = () => request(app.app.getHttpServer());

describe('status codes — the table against the metadata', () => {
  it('names every route the api exposes, and only those', () => {
    const table = ROUTES.map(keyOf).sort();
    const registered = registeredRoutes(app).map(keyOf).sort();

    expect(table).toHaveLength(63);
    expect(registered).toEqual(table);
  });

  it('matches the routes the Express router answers', () => {
    expect(expressRoutes(app)).toEqual(ROUTES.map(keyOf).sort());
  });

  it('agrees with the decorator on every route with one success status', () => {
    const declared = new Map(registeredRoutes(app).map((route) => [keyOf(route), route]));
    const wrong: string[] = [];

    for (const row of ROUTES.filter((entry) => entry.ok.length === 1)) {
      const route = declared.get(keyOf(row));
      if (route === undefined) continue;
      const expected = route.declared ?? DEFAULT_STATUS[row.method];
      if (expected !== row.ok[0]) {
        wrong.push(`${keyOf(row)}: declares ${expected}, table says ${String(row.ok[0])}`);
      }
    }

    expect(wrong).toEqual([]);
  });

  it('leaves the computed statuses to the handler', () => {
    const declared = new Map(registeredRoutes(app).map((route) => [keyOf(route), route]));

    for (const path of [
      'GET /health',
      'POST /api/v1/queue',
      'POST /api/v1/series/:id/episodes/:season/:number/watch',
    ]) {
      expect(declared.get(path)?.declared).toBeUndefined();
    }
  });
});

describe('status codes — the routes that compute it', () => {
  const seedSeries = async (anilistId: number, episodes: number[]) => {
    const series = await app.db.series.create({
      anilistId,
      titleRomaji: `Pinned Status ${anilistId}`,
      format: 'TV',
      rootFolder: `/library/Pinned ${anilistId}`,
      episodesTotal: episodes.length,
      monitored: true,
    });
    await app.db.episodes.createMany(
      series.id,
      episodes.map((number) => ({ season: 1, number })),
    );
    return series;
  };

  const seedRelease = async (
    series: { id: number; titleRomaji: string },
    episode: number,
  ): Promise<number> => {
    const [release] = await app.db.releases.insertMany([
      {
        seriesId: series.id,
        indexer: 'nyaa',
        title: `[SubsPlease] ${series.titleRomaji} - ${String(episode).padStart(2, '0')} [1080p][PT-BR]`,
        guid: `seed:${series.id}:${episode}`,
        infoHash: `${String(series.id).padStart(20, '0')}${String(episode).padStart(20, '0')}`,
        size: 1_000_000_000,
        seeders: 10,
        category: null,
        parsed: {
          resolution: '1080p',
          source: null,
          codec: null,
          audio: [],
          group: 'SubsPlease',
          season: 1,
          episodes: [episode],
          isSeasonPack: false,
          isBatch: false,
          version: 1,
          subs: 'ptbr',
          confidence: 0.9,
        },
        score: 50,
        verdict: 'accepted',
        rejectedReason: null,
        reasons: ['subs:ptbr'],
        publishedAt: null,
        fetchedAt: '2026-01-01T00:00:00.000Z',
      },
    ]);
    if (release === undefined) throw new Error('seeding a release returned no row');
    return release.id;
  };

  it('answers 202 for a fresh grab and 200 for the replay of the same release', async () => {
    const series = await seedSeries(900_001, [1]);
    const releaseId = await seedRelease(series, 1);

    await http().post('/api/v1/queue').send({ releaseId }).expect(202);
    await http().post('/api/v1/queue').send({ releaseId }).expect(200);
  });

  it('answers 202 when watch queues the download and 200 when the episode already plays', async () => {
    const grabbing = await seedSeries(900_002, [2]);
    await seedRelease(grabbing, 2);

    const grabbed = await http()
      .post(`/api/v1/series/${grabbing.id}/episodes/1/2/watch`)
      .expect(202);
    expect((grabbed.body as { state: string }).state).toBe('preparing');

    const playing = await seedSeries(900_003, [1]);
    const episodes = await http().get(`/api/v1/series/${playing.id}/episodes`).expect(200);
    const first = (episodes.body as { id: number | null; number: number }[]).find(
      (row) => row.number === 1 && row.id !== null,
    );
    if (first === undefined || first.id === null) {
      throw new Error('seeded series answered no persisted episode');
    }
    await app.db.episodes.setHasFile(first.id, true);

    const played = await http().post(`/api/v1/series/${playing.id}/episodes/1/1/watch`).expect(200);
    expect(played.body).toMatchObject({ state: 'imported' });
  });
});
