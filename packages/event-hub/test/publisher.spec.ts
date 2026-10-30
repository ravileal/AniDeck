import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  acceptedEvent,
  createPublisher,
  jsonResponse,
  requestInit,
  requestUrl,
} from './helpers.js';

const queuedPayload = {
  download_id: 'd-1',
  title: 'Yagate Kimi ni Naru - 01',
  series_id: 12,
  episodes: [1],
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('EventPublisher', () => {
  it('publishes a fresh event (202) and sends the idempotency key', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(202, acceptedEvent(42)));
    const publisher = createPublisher(fetchMock);

    const result = await publisher.publish('download.queued', queuedPayload, {
      idempotencyKey: 'd-1',
    });

    expect(result).toEqual({ eventId: 42, status: 202 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(requestUrl(fetchMock)).toBe('http://hub.test/events/download.queued');
    expect(requestInit(fetchMock)?.headers).toMatchObject({ 'X-Idempotency': 'd-1' });
    expect(JSON.parse(String(requestInit(fetchMock)?.body))).toEqual(queuedPayload);
  });

  it('treats a 200 duplicate as success and keeps the existing event id', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse(200, acceptedEvent(42, true)));
    const publisher = createPublisher(fetchMock);

    await expect(
      publisher.publish('download.queued', queuedPayload, { idempotencyKey: 'd-1' }),
    ).resolves.toEqual({ eventId: 42, status: 200 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns eventId:null and logs when the hub stays unreachable', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const errorLog = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
    const publisher = createPublisher(fetchMock);

    const result = await publisher.publish('download.queued', queuedPayload, {
      idempotencyKey: 'd-1',
    });

    expect(result).toEqual({ eventId: null, status: 0 });
    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(String(errorLog.mock.calls[0]?.[0])).toContain('download.queued');
  });

  it('retries exactly once after a network error', async () => {
    const warnLog = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(jsonResponse(202, acceptedEvent(7)));
    const publisher = createPublisher(fetchMock);

    await expect(
      publisher.publish('episode.grabbed', { download_id: 'd-1' }, { idempotencyKey: 'd-1' }),
    ).resolves.toEqual({ eventId: 7, status: 202 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(warnLog).toHaveBeenCalledTimes(1);
  });

  it('stops after the single retry when the network stays down', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
    const publisher = createPublisher(fetchMock);

    await expect(
      publisher.publish('media.added', { series_id: 1 }, { idempotencyKey: 'series:1:added' }),
    ).resolves.toEqual({ eventId: null, status: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not retry an HTTP rejection and reports its status', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(500, { error: 'boom' }));
    const publisher = createPublisher(fetchMock);

    await expect(
      publisher.publish('media.added', { series_id: 1 }, { idempotencyKey: 'series:1:added' }),
    ).resolves.toEqual({ eventId: null, status: 500 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('throws in strict mode instead of returning eventId:null', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
    const publisher = createPublisher(fetchMock, { strict: true });

    await expect(
      publisher.publish('media.added', { series_id: 1 }, { idempotencyKey: 'series:1:added' }),
    ).rejects.toThrow('fetch failed');
  });
});
