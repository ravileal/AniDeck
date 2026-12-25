import { describe, expect, it, vi } from 'vitest';
import type { TranslationService } from '../translation/translation.service.js';
import type { TranslationRequest } from './player.port.js';
import { QueueTranslationDispatcher } from './player.translation.js';

const request = (): TranslationRequest => ({
  downloadId: 'q1',
  seriesId: 12,
  season: 1,
  episode: 3,
  path: '/animes/x.mkv',
  title: 'X',
  revision: 'failure@2026-12-25T10:00:00.000Z',
});

describe('QueueTranslationDispatcher', () => {
  it('delegates the playback request to TranslationService.requestForPlayback', async () => {
    const requestForPlayback = vi.fn(async () => true);
    const service = { requestForPlayback } as unknown as TranslationService;
    const dispatcher = new QueueTranslationDispatcher(service);

    await expect(dispatcher.request(request())).resolves.toBe(true);

    expect(requestForPlayback).toHaveBeenCalledTimes(1);
    expect(requestForPlayback).toHaveBeenCalledWith(request());
  });

  it('propagates a rejected playback request as false without publishing anything', async () => {
    const requestForPlayback = vi.fn(async () => false);
    const service = { requestForPlayback } as unknown as TranslationService;
    const dispatcher = new QueueTranslationDispatcher(service);

    await expect(dispatcher.request(request())).resolves.toBe(false);

    expect(requestForPlayback).toHaveBeenCalledTimes(1);
  });
});
