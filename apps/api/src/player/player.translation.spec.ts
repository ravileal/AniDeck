import { describe, expect, it, vi } from 'vitest';
import { HubTranslationDispatcher } from './player.translation.js';

describe('HubTranslationDispatcher', () => {
  it('publishes media.imported with the status revision in the idempotency key', async () => {
    const publish = vi.fn().mockResolvedValue({ eventId: 1, status: 'ok' });
    const dispatcher = new HubTranslationDispatcher({ publish } as never);
    const accepted = await dispatcher.request({
      downloadId: 'q1',
      seriesId: 12,
      season: 1,
      episode: 3,
      path: '/animes/x.mkv',
      title: 'X',
      revision: 'failure@2026-12-25T10:00:00.000Z',
    });
    expect(accepted).toBe(true);
    expect(publish).toHaveBeenCalledWith(
      'media.imported',
      {
        event: 'Download',
        title: 'X',
        series_id: 12,
        season: 1,
        episodes: [3],
        path: '/animes/x.mkv',
        download_id: 'q1',
      },
      { idempotencyKey: 'playback:q1:3:failure@2026-12-25T10:00:00.000Z' },
    );
  });

  it('returns false when the publisher throws', async () => {
    const dispatcher = new HubTranslationDispatcher({
      publish: vi.fn().mockRejectedValue(new Error('down')),
    } as never);
    await expect(
      dispatcher.request({
        downloadId: 'q1',
        seriesId: 12,
        season: 1,
        episode: 3,
        path: '/animes/x.mkv',
        title: 'X',
        revision: 'none',
      }),
    ).resolves.toBe(false);
  });
});
