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
import {
  TranslatorExecutorClient,
  TranslatorUnavailableError,
} from './translator-executor.client.js';
import { installTranslatorCuesBodyParser } from './translator-cues.http.js';

/**
 * Task 4: the translator callback route. Timing-safe shared-token authentication, valid/invalid
 * lease answers, body validation, and the token never reaching a log line.
 * Task 5: the live `/cues` route — forwarding, error pass-through, CORS preflight and body limits.
 */

const TOKEN = 'shared-callback-secret';

let app: INestApplication;
let complete: ReturnType<typeof vi.fn>;
let noteLiveCue: ReturnType<typeof vi.fn>;
let cues: ReturnType<typeof vi.fn>;
let config: AppConfig;

const build = async (overrides: Partial<AppConfig> = {}): Promise<void> => {
  config = {
    translationJobToken: TOKEN,
    ...overrides,
  } as unknown as AppConfig;
  complete = vi.fn(async () => ({ accepted: true }));
  noteLiveCue = vi.fn(async () => undefined);
  cues = vi.fn(async () => ({
    status: 200,
    body: { cues: [{ id: 'c1', start: 0, end: 2, text: 'ola' }], model: 'argos' },
  }));
  const moduleRef = await Test.createTestingModule({
    controllers: [TranslationController],
    providers: [
      { provide: APP_CONFIG, useValue: config },
      { provide: TranslationScheduler, useValue: { complete, noteLiveCue } },
      { provide: TranslatorExecutorClient, useValue: { cues } },
    ],
  }).compile();
  app = moduleRef.createNestApplication();
  installTranslatorCuesBodyParser(app);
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

const CUES_CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'Content-Type',
  'access-control-allow-methods': 'POST, OPTIONS',
};

const assertCuesCors = (headers: Record<string, string>): void => {
  expect(headers['access-control-allow-origin']).toBe(CUES_CORS['access-control-allow-origin']);
  expect(headers['access-control-allow-headers']).toBe(CUES_CORS['access-control-allow-headers']);
  expect(headers['access-control-allow-methods']).toBe(CUES_CORS['access-control-allow-methods']);
};

const cuesBody = {
  cues: [
    { id: 'c1', start: 0, end: 2, text: 'hello' },
    { id: 'c2', start: 2, end: 4, text: 'world' },
  ],
};

const postCues = (body: unknown) =>
  request(app.getHttpServer())
    .post('/api/v1/translator/cues')
    .set('content-type', 'application/json')
    .send(body as object);

describe('POST /api/v1/translator/cues', () => {
  it('forwards valid cues with the same body and a 30 s timeout and passes the 200 back', async () => {
    const order: string[] = [];
    noteLiveCue.mockImplementation(async () => {
      order.push('noteLiveCue');
    });
    cues.mockImplementation(async () => {
      order.push('cues');
      return { status: 200, body: { cues: cuesBody.cues, model: 'argos' } };
    });

    const response = await postCues(cuesBody).expect(200);

    expect(response.body).toEqual({ cues: cuesBody.cues, model: 'argos' });
    expect(noteLiveCue).toHaveBeenCalledTimes(1);
    expect(noteLiveCue).toHaveBeenCalledWith(expect.any(Number));
    expect(cues).toHaveBeenCalledTimes(1);
    expect(cues).toHaveBeenCalledWith(cuesBody, 30_000);
    expect(order).toEqual(['noteLiveCue', 'cues']);
    assertCuesCors(response.headers);
  });

  it('passes a 503 model_not_loaded answer back intact', async () => {
    cues.mockResolvedValueOnce({ status: 503, body: { error: 'model_not_loaded' } });

    const response = await postCues(cuesBody).expect(503);

    expect(response.body).toEqual({ error: 'model_not_loaded' });
    assertCuesCors(response.headers);
  });

  it.each([
    [413, { error: 'cues demais', limit: 500 }],
    [413, { error: 'corpo grande demais', limit: 4 * 1024 * 1024 }],
    [400, { error: 'cues required' }],
    [502, { error: 'translate_failed' }],
  ])('passes status %i and body %j back intact', async (status, body) => {
    cues.mockResolvedValueOnce({ status, body });

    const response = await postCues(cuesBody).expect(status);

    expect(response.body).toEqual(body);
    assertCuesCors(response.headers);
  });

  it('turns client failures into 503 model_not_loaded and never 500', async () => {
    cues.mockRejectedValueOnce(new TranslatorUnavailableError('translator down'));
    const unavailable = await postCues(cuesBody).expect(503);
    expect(unavailable.body).toEqual({ error: 'model_not_loaded' });
    assertCuesCors(unavailable.headers);

    cues.mockRejectedValueOnce(new Error('unexpected wake failure'));
    const generic = await postCues(cuesBody).expect(503);
    expect(generic.body).toEqual({ error: 'model_not_loaded' });
    assertCuesCors(generic.headers);
  });

  it('answers OPTIONS with 204 and the translator CORS headers without calling the client', async () => {
    const response = await request(app.getHttpServer())
      .options('/api/v1/translator/cues')
      .expect(204);

    assertCuesCors(response.headers);
    expect(cues).not.toHaveBeenCalled();
    expect(noteLiveCue).not.toHaveBeenCalled();
  });

  it('rejects a body without cues with 400 before calling the client', async () => {
    await postCues({}).expect(400);
    await postCues({ cues: 'not-a-list' }).expect(400);
    await postCues({ cues: null }).expect(400);

    expect(cues).not.toHaveBeenCalled();
    expect(noteLiveCue).not.toHaveBeenCalled();
  });

  it('rejects invalid JSON with 400 json invalido and the CORS headers', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/translator/cues')
      .set('content-type', 'application/json')
      .send('{"cues": [');

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: 'json invalido' });
    assertCuesCors(response.headers);
    expect(cues).not.toHaveBeenCalled();
  });

  it('lets a valid player body over the default 100 kb limit reach the translator', async () => {
    const largeBody = {
      cues: [{ id: 'big', start: 0, end: 2, text: 'x'.repeat(150_000) }],
    };
    cues.mockResolvedValueOnce({
      status: 200,
      body: { cues: largeBody.cues, model: 'argos' },
    });

    const response = await postCues(largeBody).expect(200);

    expect(cues).toHaveBeenCalledWith(largeBody, 30_000);
    expect(response.body).toEqual({ cues: largeBody.cues, model: 'argos' });
  });

  it('rejects a body over 4 MiB locally with 413 corpo grande demais and never calls the client', async () => {
    const tooLarge = {
      cues: [{ id: 'huge', start: 0, end: 2, text: 'x'.repeat(4 * 1024 * 1024 + 100) }],
    };

    const response = await postCues(tooLarge);

    expect(response.status).toBe(413);
    expect(response.body).toMatchObject({ error: 'corpo grande demais' });
    assertCuesCors(response.headers);
    expect(cues).not.toHaveBeenCalled();
    expect(noteLiveCue).not.toHaveBeenCalled();
  });
});
