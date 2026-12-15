import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ConflictException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QueueItemDto } from './dto/queue-item.dto.js';
import { QueueChangeNotifier } from './queue.change.notifier.js';
import { QueueController } from './queue.controller.js';
import { QueueService } from './queue.service.js';

/**
 * T43 route coverage over a real HTTP socket: `POST /api/v1/queue/:id/pause` and `…/resume` answer
 * **200** with the updated DTO (the client was already called, so there is no asynchronous work the
 * 202 of retry/cancel would promise) and a service refusal keeps its status and body.
 */

const NOW = '2026-11-16T12:00:00.000Z';

const item = (overrides: Partial<QueueItemDto> = {}): QueueItemDto =>
  ({
    id: '11111111-2222-3333-4444-555555555555',
    seriesId: 7,
    state: 'downloading',
    pausedAt: null,
    downloadRemovedAt: null,
    ...overrides,
  }) as QueueItemDto;

interface Harness {
  url: string;
  pause: ReturnType<typeof vi.fn>;
  resume: ReturnType<typeof vi.fn>;
  cancelEpisode: ReturnType<typeof vi.fn>;
}

const openApps: NestExpressApplication[] = [];

afterEach(async () => {
  await Promise.all(openApps.splice(0).map((app) => app.close()));
});

const boot = async (): Promise<Harness> => {
  const pause = vi.fn(async (id: string) => item({ id, pausedAt: NOW }));
  const resume = vi.fn(async (id: string) => item({ id, pausedAt: null }));
  const cancelEpisode = vi.fn(async (id: string, number: number) =>
    item({ id, episodes: [26].filter((episode) => episode !== number) }),
  );
  const changes = { notify: vi.fn() };

  const moduleRef = await Test.createTestingModule({
    controllers: [QueueController],
    providers: [
      {
        provide: QueueService,
        useValue: { pause, resume, cancelEpisode } as unknown as QueueService,
      },
      { provide: QueueChangeNotifier, useValue: changes as unknown as QueueChangeNotifier },
    ],
  }).compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  await app.listen(0, '127.0.0.1');
  openApps.push(app);

  const address = app.getHttpServer().address() as AddressInfo;
  return { url: `http://127.0.0.1:${address.port}/api/v1/queue`, pause, resume, cancelEpisode };
};

describe('QueueController pause/resume (T43)', () => {
  it('answers 200 with the paused row', async () => {
    const harness = await boot();

    const response = await fetch(`${harness.url}/${item().id}/pause`, { method: 'POST' });

    expect(response.status).toBe(200);
    const body = (await response.json()) as QueueItemDto;
    expect(body.pausedAt).toBe(NOW);
    // Pausing is not a state change: the row still downloads, just stopped.
    expect(body.state).toBe('downloading');
    expect(harness.pause).toHaveBeenCalledWith(item().id);
    expect(harness.resume).not.toHaveBeenCalled();
  });

  it('answers 200 with the resumed row', async () => {
    const harness = await boot();

    const response = await fetch(`${harness.url}/${item().id}/resume`, { method: 'POST' });

    expect(response.status).toBe(200);
    const body = (await response.json()) as QueueItemDto;
    expect(body.pausedAt).toBeNull();
    expect(harness.resume).toHaveBeenCalledWith(item().id);
  });

  it('keeps the 409 and its reason when the service refuses', async () => {
    const harness = await boot();
    harness.pause.mockRejectedValue(new ConflictException({ error: 'not_pausable' }));

    const response = await fetch(`${harness.url}/${item().id}/pause`, { method: 'POST' });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'not_pausable' });
  });
});

describe('QueueController cancel-episode (spec 51)', () => {
  it('answers 202 with the trimmed item and names the episode number', async () => {
    const harness = await boot();

    const response = await fetch(`${harness.url}/${item().id}/episodes/11/cancel`, {
      method: 'POST',
    });

    expect(response.status).toBe(202);
    const body = (await response.json()) as QueueItemDto;
    expect(body.episodes).toEqual([26]);
    expect(harness.cancelEpisode).toHaveBeenCalledWith(item().id, 11);
    expect(harness.pause).not.toHaveBeenCalled();
    expect(harness.resume).not.toHaveBeenCalled();
  });
});
