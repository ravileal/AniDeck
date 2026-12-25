import { describe, expect, it } from 'vitest';
import type { QueueFileInfo, QueueItem, QueueItemTranslation } from '../../db/types.js';
import { toQueueItemDto } from './queue-item.dto.js';

/**
 * T26.1 — the two fields the queue screen was missing.
 *
 * `files` answers "which library file did this row import?" without the client joining anything,
 * and `translation` answers "did the translator handle it?" from the last `subtitle.status` the hub
 * delivered. Both are filled from the read the service already made, so this spec drives the mapper
 * alone: no database, no clock, no I/O.
 */

const item = (overrides: Partial<QueueItem> = {}): QueueItem => ({
  id: 'queue-1',
  seriesId: 7,
  releaseId: 5,
  season: 1,
  episodes: [3, 1],
  magnet: null,
  torrentUrl: null,
  infoHash: 'abcdef0123456789abcdef0123456789abcdef01',
  state: 'imported',
  attempts: 0,
  lastError: null,
  removedEpisodes: [],
  downloadRemovedAt: null,
  queuePriority: 0,
  jumpedAt: null,
  createdAt: '2026-11-05T12:00:00.000Z',
  updatedAt: '2026-11-05T12:00:00.000Z',
  ...overrides,
});

const file = (episode: number, path: string, size = 1_500_000_000): QueueFileInfo => ({
  episode,
  path,
  size,
});

const translation = (overrides: Partial<QueueItemTranslation> = {}): QueueItemTranslation => ({
  downloadId: 'queue-1',
  status: 'ok',
  reason: null,
  file: '/library/E01.mkv',
  at: '2026-11-05T13:00:00.000Z',
  ...overrides,
});

describe('toQueueItemDto — files and translation (T26.1)', () => {
  it('answers an empty list and a null translation while nothing imported', () => {
    const dto = toQueueItemDto(item(), { seriesTitle: 'Show', release: null, transitions: [] });

    expect(dto.files).toEqual([]);
    expect(dto.translation).toBeNull();
  });

  it('orders the files by episode and names each one by its basename', () => {
    const dto = toQueueItemDto(item({ episodes: [3, 1] }), {
      seriesTitle: 'Show',
      release: null,
      transitions: [],
      files: [
        file(3, '/library/Show/Show - S01E03.mkv', 800_000_000),
        file(1, '/library/Show/Show - S01E01.mkv'),
      ],
    });

    expect(dto.files).toEqual([
      {
        episode: 1,
        name: 'Show - S01E01.mkv',
        size: 1_500_000_000,
        path: '/library/Show/Show - S01E01.mkv',
      },
      {
        episode: 3,
        name: 'Show - S01E03.mkv',
        size: 800_000_000,
        path: '/library/Show/Show - S01E03.mkv',
      },
    ]);
  });

  it('carries the last delivery as the row translation', () => {
    const dto = toQueueItemDto(item(), {
      seriesTitle: 'Show',
      release: null,
      transitions: [],
      translation: translation({ status: 'skipped', reason: 'already_ptbr' }),
    });

    expect(dto.translation).toEqual({
      status: 'skipped',
      at: '2026-11-05T13:00:00.000Z',
      reason: 'already_ptbr',
    });
  });

  it('keeps a failure with its reason and a success with none', () => {
    const failed = toQueueItemDto(item(), {
      seriesTitle: 'Show',
      release: null,
      transitions: [],
      translation: translation({ status: 'failure', reason: 'ffmpeg_exit_1' }),
    });
    const ok = toQueueItemDto(item(), {
      seriesTitle: 'Show',
      release: null,
      transitions: [],
      translation: translation(),
    });

    expect(failed.translation).toMatchObject({ status: 'failure', reason: 'ffmpeg_exit_1' });
    expect(ok.translation).toMatchObject({ status: 'ok', reason: null });
  });

  it('carries a deferred translation with its reason', () => {
    const dto = toQueueItemDto(item(), {
      seriesTitle: 'Show',
      release: null,
      transitions: [],
      translation: translation({ status: 'deferred', reason: 'no_space' }),
    });

    expect(dto.translation).toEqual({
      status: 'deferred',
      at: '2026-11-05T13:00:00.000Z',
      reason: 'no_space',
    });
  });
});

describe('toQueueItemDto — the field table', () => {
  it('projects every contract field and nothing else', () => {
    const dto = toQueueItemDto(item(), { seriesTitle: 'Show', release: null, transitions: [] });

    // The table is the wire contract: a field added to `QueueItemDto` without a row is a type
    // error, and a row without a field would show up here.
    expect(Object.keys(dto).sort()).toEqual(
      [
        'attempts',
        'chainId',
        'createdAt',
        'downloadRemovedAt',
        'episodes',
        'files',
        'id',
        'jumpedAt',
        'lastError',
        'pausedAt',
        'phase',
        'prepareError',
        'queuePriority',
        'releaseId',
        'removedEpisodes',
        'season',
        'series',
        'seriesId',
        'source',
        'state',
        'swap',
        'timeline',
        'translation',
        'updatedAt',
      ].sort(),
    );
    // `transitions` is the one key the table leaves out: the detail route attaches it afterwards.
    expect(dto).not.toHaveProperty('transitions');
  });

  it('carries the jump fields and defaults a legacy row to never jumped', () => {
    const jumped = toQueueItemDto(
      item({ queuePriority: 7, jumpedAt: '2026-11-05T13:00:00.000Z' }),
      {
        seriesTitle: 'Show',
        release: null,
        transitions: [],
      },
    );
    const legacy = toQueueItemDto(
      {
        ...item(),
        queuePriority: undefined,
        jumpedAt: undefined,
      } as unknown as QueueItem,
      { seriesTitle: 'Show', release: null, transitions: [] },
    );

    expect(jumped.queuePriority).toBe(7);
    expect(jumped.jumpedAt).toBe('2026-11-05T13:00:00.000Z');
    expect(legacy.queuePriority).toBe(0);
    expect(legacy.jumpedAt).toBeNull();
  });
});
