import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QueueItemDTO, QueuePhase, QueueState } from '../../api/types';
import { QueueRow } from './QueueRow';

/**
 * The failed row had no way out of the queue: `Tentar novamente` and `Cancelar` were all it had,
 * and the api refuses both for a `failed` row (`retry` only after it is no longer failed,
 * `cancel` never on a terminal row). "Dispensar" is the explicit exit — and it belongs to the two
 * settled states only, because every other row already has a verb that removes it from the queue.
 */

const PHASE_OF: Readonly<Record<QueueState, QueuePhase>> = {
  queued: 'queued',
  published: 'queued',
  downloading: 'downloading',
  importing: 'importing',
  imported: 'imported',
  failed: 'failed',
  cancelled: 'cancelled',
  swapped: 'swapped',
};

const item = (state: QueueState): QueueItemDTO => ({
  id: '11111111-2222-3333-4444-555555555555',
  seriesId: 7,
  releaseId: 42,
  season: 1,
  episodes: [1],
  state,
  attempts: 1,
  lastError: state === 'failed' ? 'no_healthy_peers' : null,
  createdAt: '2026-12-01T03:00:00.000Z',
  updatedAt: '2026-12-01T03:20:00.000Z',
  series: { id: 7, title: 'Yagate Kimi ni Naru' },
  source: {
    indexer: 'nyaa',
    title: '[SubsPlease] Yagate Kimi ni Naru - 01 (1080p)',
    pageUrl: 'https://nyaa.si/view/1998395',
    infoHash: '0123456789abcdef0123456789abcdef01234567',
    size: 1_234_567_890,
    category: 'Anime - English-translated',
  },
  timeline: [{ state, at: '2026-12-01T03:00:00.000Z' }],
  files: [],
  removedEpisodes: [],
  translation: null,
  prepareError: null,
  downloadRemovedAt: null,
  pausedAt: null,
  queuePriority: 0,
  jumpedAt: null,
  chainId: '11111111-2222-3333-4444-555555555555',
  swap: null,
  phase: PHASE_OF[state],
});

const renderRow = (state: QueueState, onDismiss?: (row: QueueItemDTO) => void): void => {
  render(
    <QueueRow item={item(state)} onRetry={vi.fn()} onCancel={vi.fn()} onDismiss={onDismiss} />,
  );
};

afterEach(cleanup);

describe('QueueRow — Dispensar', () => {
  it('offers Dispensar beside Tentar novamente on a failed row and reports the row', () => {
    const onDismiss = vi.fn();
    renderRow('failed', onDismiss);

    expect(screen.getByLabelText('Tentar novamente')).toBeTruthy();
    const dismiss = screen.getByLabelText('Dispensar S01E01');
    fireEvent.click(dismiss);

    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onDismiss.mock.calls[0]?.[0]).toMatchObject({
      id: '11111111-2222-3333-4444-555555555555',
    });
  });

  it('offers it on a cancelled row too: that row can never move again', () => {
    renderRow('cancelled', vi.fn());

    expect(screen.getByLabelText('Dispensar S01E01')).toBeTruthy();
  });

  it.each(['queued', 'published', 'downloading', 'importing', 'imported'] as const)(
    'does not offer it on a %s row — that row has its own verb',
    (state) => {
      renderRow(state, vi.fn());

      expect(screen.queryByLabelText('Dispensar S01E01')).toBeNull();
    },
  );

  it('draws nothing when the page passes no dismiss handler', () => {
    renderRow('failed');

    expect(screen.queryByLabelText('Dispensar S01E01')).toBeNull();
  });
});
