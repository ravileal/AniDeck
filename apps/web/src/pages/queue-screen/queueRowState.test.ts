import { describe, expect, it } from 'vitest';
import type { QueueItemDTO, QueuePhase, QueueState } from '../../api/types';
import { actionsFor } from './queueRowActions';
import { deriveQueueRowState } from './queueRowState';

/**
 * T0.3: the api always sends `removedEpisodes` (`queue-item.dto.ts`) and `docs/contracts.md`
 * promises the row says "arquivo excluído" instead of showing a complete import. These cases pin
 * the derived state to that promise: the row with a deleted library file is its own kind, with its
 * own words, and a row with nothing removed keeps reading as the import it is.
 */

/** The phase the api derives from a row's state (`queuePhaseOf`): `published` still waits as `queued`. */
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

/** The phase the api derives from a row's state: `published` still waits as `queued`. */
const phaseOf = (state: QueueState | undefined): QueuePhase => PHASE_OF[state ?? 'imported'];

const TIMESTAMP = '2026-12-01T03:00:00.000Z';

const importedItem = (overrides: Partial<QueueItemDTO> = {}): QueueItemDTO => ({
  id: '11111111-2222-3333-4444-555555555555',
  seriesId: 7,
  releaseId: 42,
  season: 1,
  episodes: [1, 2, 3],
  state: 'imported',
  attempts: 1,
  lastError: null,
  createdAt: TIMESTAMP,
  updatedAt: TIMESTAMP,
  series: { id: 7, title: 'Yagate Kimi ni Naru' },
  source: {
    indexer: 'nyaa',
    title: '[SubsPlease] Yagate Kimi ni Naru - 01-03 (1080p)',
    pageUrl: 'https://nyaa.si/view/1998395',
    infoHash: '0123456789abcdef0123456789abcdef01234567',
    size: 1_234_567_890,
    category: 'Anime - English-translated',
  },
  timeline: [{ state: 'imported', at: TIMESTAMP }],
  files: [
    { episode: 1, name: 'Yagate Kimi ni Naru - 01.mkv', size: 400_000_000, path: '/lib/e1.mkv' },
  ],
  translation: null,
  removedEpisodes: [],
  prepareError: null,
  downloadRemovedAt: null,
  pausedAt: null,
  chainId: '11111111-2222-3333-4444-555555555555',
  swap: null,
  phase: phaseOf(overrides.state),
  ...overrides,
  // The api derives the phase from the state; a case that overrides one must move the other too.
});

describe('deriveQueueRowState — removed library files', () => {
  it('reads a row whose library files were deleted as files_removed, not as a complete import', () => {
    const row = deriveQueueRowState({ item: importedItem({ removedEpisodes: [2, 3] }) });

    expect(row.kind).toBe('files_removed');
    expect(row.label).toBe('2 arquivos excluídos');
    expect(row.tone).toBe('warning');
  });

  it('says it in the singular when only one file is gone', () => {
    const row = deriveQueueRowState({ item: importedItem({ removedEpisodes: [2] }) });

    expect(row.label).toBe('1 arquivo excluído');
  });

  it('keeps the complete import when nothing was removed', () => {
    const row = deriveQueueRowState({ item: importedItem() });

    expect(row.kind).toBe('imported');
    expect(row.label).toBe('Importado');
    expect(row.tone).toBe('success');
  });

  it('still offers what is left on disk: watching and the file list', () => {
    const row = deriveQueueRowState({
      item: importedItem({ removedEpisodes: [2, 3] }),
      offers: { files: true },
    });

    expect(actionsFor(row)).toEqual(['play', 'files']);
  });
});
