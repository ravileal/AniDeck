import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NoopEventPublisher } from '../src/noop-publisher.js';
import type { EventPublisherPort } from '../src/types.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('NoopEventPublisher', () => {
  it('records topic, payload and options and returns an accepted result', async () => {
    const publisher = new NoopEventPublisher({ eventId: 3, status: 202 });

    const result = await publisher.publish(
      'media.added',
      { event: 'SeriesAdd', series_id: 12 },
      { idempotencyKey: 'series:12:added' },
    );

    expect(result).toEqual({ eventId: 3, status: 202 });
    expect(publisher.calls).toEqual([
      {
        topic: 'media.added',
        payload: { event: 'SeriesAdd', series_id: 12 },
        options: { idempotencyKey: 'series:12:added' },
      },
    ]);
  });

  it('is usable anywhere an EventPublisherPort is expected', async () => {
    const publisher: EventPublisherPort = new NoopEventPublisher();

    await publisher.publish('download.queued', { download_id: 'd-1' }, { idempotencyKey: 'd-1' });

    expect(publisher).toBeInstanceOf(NoopEventPublisher);
    expect((publisher as NoopEventPublisher).calls).toHaveLength(1);
  });

  it('can simulate a hub outage through setResult', async () => {
    const publisher = new NoopEventPublisher();
    publisher.setResult({ eventId: null, status: 0 });

    await expect(
      publisher.publish('file.removed', { path: '/animes/x.mkv' }, { idempotencyKey: 'f-1' }),
    ).resolves.toEqual({ eventId: null, status: 0 });
  });

  it('never logs or touches the network', async () => {
    const errorLog = vi.spyOn(Logger.prototype, 'error');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await new NoopEventPublisher().publish('series.removed', {}, { idempotencyKey: 's-1' });

    expect(errorLog).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
