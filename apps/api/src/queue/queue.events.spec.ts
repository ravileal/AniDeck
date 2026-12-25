import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../config/config.js';
import type { QueueRepository } from '../db/ports.js';
import type { QueueItem } from '../db/types.js';
import type { TranslationService } from '../translation/translation.service.js';
import type { DownloadCompletedPayload, ImporterPort } from './importer.port.js';
import { QueueEventService } from './queue.events.js';

/**
 * Task 3: the import hook. A successful import enqueues one translation job per placed file,
 * best effort — the import row and answer never fail because of translation.
 */

const ITEM_ID = 'queue-1';
const SERIES_ID = 7;
const config = { downloadsPath: '/downloads/anime' } as AppConfig;

const item = (overrides: Partial<QueueItem> = {}): QueueItem => ({
  id: ITEM_ID,
  seriesId: SERIES_ID,
  releaseId: 5,
  season: 1,
  episodes: [1],
  magnet: null,
  torrentUrl: null,
  infoHash: 'abcdef0123456789abcdef0123456789abcdef01',
  state: 'importing',
  attempts: 0,
  lastError: null,
  removedEpisodes: [],
  downloadRemovedAt: null,
  queuePriority: 0,
  jumpedAt: null,
  createdAt: '2026-12-25T10:00:00.000Z',
  updatedAt: '2026-12-25T10:00:00.000Z',
  ...overrides,
});

const build = (
  options: {
    row?: QueueItem;
    imported?: boolean;
    files?: string[];
    translation?: { enqueueForFile: ReturnType<typeof vi.fn> } | null;
    order?: string[];
  } = {},
) => {
  let row = options.row ?? item();
  const order = options.order ?? [];
  const transition = vi.fn(async (id: string, state: QueueItem['state']) => {
    if (id !== row.id) return null;
    order.push(`transition:${state}`);
    row = { ...row, state };
    return row;
  });
  const queue = {
    findById: vi.fn(async (id: string) => (id === row.id ? row : null)),
    transition,
    list: vi.fn(async () => []),
  } as unknown as QueueRepository;
  const importer = {
    import: vi.fn(async () => {
      order.push('import');
      return {
        imported: options.imported ?? true,
        files: options.files ?? ['/animes/Show/ep01.mkv', '/animes/Show/ep02.mkv'],
      };
    }),
  } as unknown as ImporterPort;
  const translation =
    options.translation === undefined || options.translation === null
      ? null
      : (options.translation as unknown as TranslationService);
  const events = new QueueEventService({
    queue,
    importer,
    config,
    ...(translation === null ? {} : { translation }),
  });
  const payload: DownloadCompletedPayload = { download_id: ITEM_ID };
  return { events, queue, importer, translation, payload, order, row: () => row };
};

describe('QueueEventService — translation enqueue after import', () => {
  it('enqueues one translation job per imported file after the imported transition', async () => {
    const order: string[] = [];
    const enqueueForFile = vi.fn(async () => {
      order.push('translation');
      return null;
    });
    const harness = build({ translation: { enqueueForFile }, order });

    await harness.events.complete(harness.payload);
    await harness.events.whenIdle();

    expect(harness.row().state).toBe('imported');
    expect(enqueueForFile).toHaveBeenCalledTimes(2);
    expect(enqueueForFile).toHaveBeenNthCalledWith(1, {
      path: '/animes/Show/ep01.mkv',
      seriesId: SERIES_ID,
      source: 'import',
    });
    expect(enqueueForFile).toHaveBeenNthCalledWith(2, {
      path: '/animes/Show/ep02.mkv',
      seriesId: SERIES_ID,
      source: 'import',
    });
    // ORDER: the row is imported before the translation hook runs.
    expect(harness.order.indexOf('transition:imported')).toBeLessThan(
      harness.order.indexOf('translation'),
    );
    // NEGATIVE: a failed import never reaches the translation hook.
    expect(harness.order).not.toContain('import_failed');
  });

  it('never fails the import when the translation hook throws', async () => {
    const enqueueForFile = vi.fn(async () => {
      throw new Error('translation database down');
    });
    const harness = build({ translation: { enqueueForFile } });

    await expect(harness.events.complete(harness.payload)).resolves.toEqual({
      ok: true,
      imported: false,
      reason: 'accepted',
    });
    await expect(harness.events.whenIdle()).resolves.toBeUndefined();

    expect(harness.row().state).toBe('imported');
    expect(enqueueForFile).toHaveBeenCalledTimes(2);
    // NEGATIVE: the row did not fall back to failed because translation broke.
    expect(harness.row().state).not.toBe('failed');
  });

  it('does not enqueue translations when the import did not import anything', async () => {
    const enqueueForFile = vi.fn(async () => null);
    const harness = build({ translation: { enqueueForFile }, imported: false });

    await harness.events.complete(harness.payload);
    await harness.events.whenIdle();

    expect(harness.row().state).toBe('failed');
    expect(enqueueForFile).not.toHaveBeenCalled();
  });

  it('still imports when no translation service is wired', async () => {
    const harness = build();

    await harness.events.complete(harness.payload);
    await harness.events.whenIdle();

    expect(harness.row().state).toBe('imported');
    expect(harness.queue.transition).toHaveBeenCalledWith(ITEM_ID, 'imported', { lastError: null });
  });
});
