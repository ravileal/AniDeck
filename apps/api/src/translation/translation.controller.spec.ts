import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config/config.js';
import { APP_CONFIG } from '../config/config.module.js';
import { TranslationController } from './translation.controller.js';
import { TranslationScheduler } from './translation.scheduler.js';

/**
 * Task 4: the translator callback route. Timing-safe shared-token authentication, valid/invalid
 * lease answers, body validation, and the token never reaching a log line.
 */

const TOKEN = 'shared-callback-secret';

let app: INestApplication;
let complete: ReturnType<typeof vi.fn>;
let config: AppConfig;

const build = async (overrides: Partial<AppConfig> = {}): Promise<void> => {
  config = {
    translationJobToken: TOKEN,
    ...overrides,
  } as unknown as AppConfig;
  complete = vi.fn(async () => ({ accepted: true }));
  const moduleRef = await Test.createTestingModule({
    controllers: [TranslationController],
    providers: [
      { provide: APP_CONFIG, useValue: config },
      { provide: TranslationScheduler, useValue: { complete } },
    ],
  }).compile();
  app = moduleRef.createNestApplication();
  await app.init();
};

const post = (body: Record<string, unknown>, token?: string) => {
  const requestBuilder = request(app.getHttpServer()).post('/api/v1/events/translation-job');
  if (token !== undefined) requestBuilder.set('X-Translation-Token', token);
  return requestBuilder.send(body);
};

const validBody = {
  job_id: 'job-1',
  lease_token: 'lease-1',
  status: 'ok',
  reason: 'fallback_lines=1/2',
  seconds: 12.3,
  tvdb_id: 99,
};

beforeEach(async () => {
  await build();
});

afterEach(async () => {
  await app.close();
});

describe('POST /api/v1/events/translation-job', () => {
  it('rejects a missing or wrong token with 401 and calls nothing', async () => {
    await post(validBody).expect(401);
    await post(validBody, 'wrong-token').expect(401);

    expect(complete).not.toHaveBeenCalled();
  });

  it('rejects every request when no token is configured', async () => {
    await app.close();
    await build({ translationJobToken: '' });

    await post(validBody, '').expect(401);
    await post(validBody, 'anything').expect(401);
    expect(complete).not.toHaveBeenCalled();
  });

  it('accepts the valid token and lease and returns {ok:true, accepted:true}', async () => {
    const response = await post(validBody, TOKEN).expect(200);

    expect(response.body).toEqual({ ok: true, accepted: true });
    expect(complete).toHaveBeenCalledWith({
      job_id: 'job-1',
      lease_token: 'lease-1',
      status: 'ok',
      reason: 'fallback_lines=1/2',
      seconds: 12.3,
      tvdb_id: 99,
    });
  });

  it('returns 200 {ok:true, accepted:false} for an unknown job or stale lease', async () => {
    complete.mockResolvedValueOnce({ accepted: false });

    const response = await post(validBody, TOKEN).expect(200);

    expect(response.body).toEqual({ ok: true, accepted: false });
  });

  it('rejects a malformed body with 400 and does not call the scheduler', async () => {
    await post({ ...validBody, status: 'bogus' }, TOKEN).expect(400);
    await post({ job_id: 'job-1', lease_token: '', status: 'ok' }, TOKEN).expect(400);
    await post({ ...validBody, seconds: 'fast' }, TOKEN).expect(400);
    await post({ ...validBody, tvdb_id: 1.5 }, TOKEN).expect(400);

    expect(complete).not.toHaveBeenCalled();
  });

  it('never writes the shared token to any log line', async () => {
    const logs: string[] = [];
    const capture = (...args: unknown[]): void => {
      logs.push(args.map(String).join(' '));
    };
    const spies = [
      vi.spyOn(Logger.prototype, 'log').mockImplementation(capture),
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(capture),
      vi.spyOn(Logger.prototype, 'error').mockImplementation(capture),
      vi.spyOn(Logger.prototype, 'debug').mockImplementation(capture),
      vi.spyOn(Logger.prototype, 'verbose').mockImplementation(capture),
      vi.spyOn(console, 'log').mockImplementation(capture),
      vi.spyOn(console, 'warn').mockImplementation(capture),
      vi.spyOn(console, 'error').mockImplementation(capture),
    ];
    try {
      await post(validBody, TOKEN).expect(200);
      await post(validBody, 'wrong-token').expect(401);
      expect(logs.join('\n')).not.toContain(TOKEN);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
