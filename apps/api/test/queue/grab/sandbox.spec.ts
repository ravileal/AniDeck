import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import Database from 'better-sqlite3';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { AppModule } from '../../../src/app.module.js';
import { createValidationPipe } from '../../../src/common/validation.js';
import { loadConfig } from '../../../src/config/config.js';
import { APP_CONFIG } from '../../../src/config/config.module.js';
import { DATABASE_CONTEXT } from '../../../src/db/nest.providers.js';
import type { DatabaseContext } from '../../../src/db/index.js';
import { missingWebDist } from '../../helpers.js';
import { seedRelease } from './helpers.js';

/**
 * Opt-in acceptance proof for task T4.2 against the **real sandbox hub**.
 *
 * It is skipped unless `GRAB_E2E=1`, so `pnpm nx test api` and `scripts/gate.sh` stay offline.
 * The run that produced the task evidence used:
 *
 *   GRAB_E2E=1 \
 *   HUB_URL=http://127.0.0.1:8495 \
 *   HUB_E2E_DB=/home/ravi/projects/anime-tracker-wt/event-hub-module/infra/sandbox/data/hub/event-hub.db \
 *   pnpm exec vitest run test/queue/grab/sandbox.spec.ts
 *
 * It boots the real `AppModule` (real `EventPublisher`, no publisher override) on a throwaway
 * SQLite file, grabs a seeded release twice and then reads the hub's SQLite database read-only to
 * prove: exactly one `download.queued`, one `episode.grabbed`, and one delivery row for the
 * `transmission-add` subscriber. `HUB_E2E_DB` is optional — without it only the HTTP assertions
 * and the printed download id run.
 */
const ENABLED = process.env.GRAB_E2E === '1';
const HUB_URL = process.env.HUB_URL ?? 'http://127.0.0.1:8495';
const HUB_DB = process.env.HUB_E2E_DB;

interface HubEventRow {
  id: number;
  topic: string;
}

interface HubDeliveryRow {
  id: number;
  status: string;
  subscriber: string;
}

const waitForDelivery = async (downloadId: string): Promise<HubDeliveryRow[]> => {
  if (HUB_DB === undefined) return [];
  const hub = new Database(HUB_DB, { readonly: true });
  try {
    const query = hub.prepare(
      `select d.id as id, d.status as status, s.name as subscriber
         from deliveries d
         join subscribers s on s.id = d.subscriber_id
        where d.event_id in (select id from events where idempotency_key = ?)
        order by d.id`,
    );
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const rows = query.all(downloadId) as HubDeliveryRow[];
      if (rows.length > 0) return rows;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return [];
  } finally {
    hub.close();
  }
};

const readHubEvents = (keys: string[]): HubEventRow[] => {
  if (HUB_DB === undefined) return [];
  const hub = new Database(HUB_DB, { readonly: true });
  try {
    const placeholders = keys.map(() => '?').join(', ');
    return hub
      .prepare(
        `select e.id as id, t.name as topic
           from events e
           join topics t on t.id = e.topic_id
          where e.idempotency_key in (${placeholders})
          order by e.id`,
      )
      .all(...keys) as HubEventRow[];
  } finally {
    hub.close();
  }
};

describe.skipIf(!ENABLED)('sandbox: POST /api/v1/queue against the real hub', () => {
  it('answers 202 then 200 and leaves exactly one event pair + one delivery', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'anime-tracker-grab-e2e-'));
    const dbPath = join(directory, 'grab-e2e.db');
    process.env.DB_PATH = dbPath;

    const config = loadConfig({
      DB_PATH: dbPath,
      LIBRARY_PATH: join(directory, 'library'),
      WEB_DIST: missingWebDist(),
      HUB_URL,
    });

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(APP_CONFIG)
      .useValue(config)
      .compile();
    const app = moduleRef.createNestApplication<NestExpressApplication>();
    app.useGlobalPipes(createValidationPipe());
    await app.init();

    try {
      const db = app.get<DatabaseContext>(DATABASE_CONTEXT);
      const { release } = await seedRelease(db);

      const first = await request(app.getHttpServer())
        .post('/api/v1/queue')
        .send({ releaseId: release.id });
      expect(first.status).toBe(202);
      const downloadId = (first.body as { id: string }).id;
      console.log(`POST #1 -> 202 download_id=${downloadId}`);

      const second = await request(app.getHttpServer())
        .post('/api/v1/queue')
        .send({ releaseId: release.id });
      expect(second.status).toBe(200);
      expect((second.body as { id: string }).id).toBe(downloadId);
      console.log(`POST #2 -> 200 download_id=${downloadId} (same row, nothing republished)`);

      const transitions = (first.body as { transitions: { eventId: number | null }[] }).transitions;
      console.log(`transitions event ids: ${transitions.map((row) => row.eventId).join(', ')}`);
      expect(transitions.map((row) => row.eventId).filter((id) => id !== null)).toHaveLength(2);

      const events = readHubEvents([downloadId, `${downloadId}:grabbed`]);
      console.log(`hub events: ${events.map((row) => `${row.topic}#${row.id}`).join(', ')}`);
      const deliveries = await waitForDelivery(downloadId);
      console.log(
        `hub deliveries: ${deliveries
          .map((row) => `#${row.id} ${row.subscriber} (${row.status})`)
          .join(', ')}`,
      );

      if (HUB_DB !== undefined) {
        expect(events.map((row) => row.topic)).toEqual(['download.queued', 'episode.grabbed']);
        expect(deliveries).toHaveLength(1);
        expect(deliveries[0]?.subscriber).toBe('transmission-add');
      }
    } finally {
      await app.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
