import { describe, expect, it } from 'vitest';
import { buildQueueItemRow } from './queue-insert.row.js';
import { mapQueueItem, mapQueueItemWithContext, mapQueueTransition } from './queue.row.js';
import type { QueueItemContextRow, QueueItemRow } from './queue.row.js';

/**
 * The queue mappers are the boundary between the `snake_case` row and every DTO the api serves, so
 * the tolerance rules live here: JSON columns decode to arrays, a column a migration added later
 * reads as its default, and an invalid state is the one thing that throws.
 */

const queueRow = (overrides: Partial<QueueItemRow> = {}): QueueItemRow => ({
  id: 'd1',
  series_id: 7,
  release_id: 3,
  season: 1,
  episodes: '[2,1]',
  magnet: 'magnet:?xt=urn:btih:abc',
  torrent_url: null,
  info_hash: 'abc',
  state: 'queued',
  attempts: 1,
  last_error: null,
  removed_episodes: '[4]',
  download_removed_at: null,
  paused_at: null,
  queue_priority: 3,
  jumped_at: '2026-01-01T00:00:30.000Z',
  prepare_state: 'ready',
  prepare_error: null,
  chain_id: null,
  swap_index: 2,
  swap_reason: 'no_peers',
  health_verdict: 'healthy',
  health_checked_at: '2026-01-01T00:00:00.000Z',
  health_details: '{"verdict":"healthy","peersConnected":4}',
  strikes: 1,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

const contextRow = (overrides: Partial<QueueItemContextRow> = {}): QueueItemContextRow => ({
  ...queueRow(),
  series_title: 'Yagate Kimi ni Naru',
  release_pk: 3,
  release_series_id: 7,
  release_indexer: 'nyaa',
  release_title: '[SubsPlease] Yagate - 01 (1080p)',
  release_guid: 'guid-1',
  release_info_hash: 'abc',
  release_size: 1_400_000_000,
  release_seeders: null,
  release_category: '1_2',
  release_parsed: '{"episode":1}',
  release_score: 90,
  release_verdict: 'accepted',
  release_rejected_reason: null,
  release_reasons: '["subs"]',
  release_published_at: '2025-12-31T00:00:00.000Z',
  release_fetched_at: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

describe('mapQueueItem', () => {
  it('decodes the JSON columns and keeps the domain vocabulary', () => {
    const item = mapQueueItem(queueRow());

    expect(item.episodes).toEqual([2, 1]);
    expect(item.removedEpisodes).toEqual([4]);
    expect(item.healthDetails).toEqual({ verdict: 'healthy', peersConnected: 4 });
    expect(item.prepareState).toBe('ready');
    expect(item.swapIndex).toBe(2);
    expect(item.releaseId).toBe(3);
    expect(item.queuePriority).toBe(3);
    expect(item.jumpedAt).toBe('2026-01-01T00:00:30.000Z');
  });

  it('reads a column a later migration added as its documented default', () => {
    const legacy = {
      ...queueRow(),
      paused_at: undefined,
      queue_priority: undefined,
      jumped_at: undefined,
      prepare_state: undefined,
      chain_id: undefined,
      swap_index: undefined,
      swap_reason: undefined,
      health_verdict: undefined,
      health_checked_at: undefined,
      health_details: undefined,
      strikes: undefined,
    } as unknown as QueueItemRow;

    const item = mapQueueItem(legacy);

    expect(item.pausedAt).toBeNull();
    expect(item.queuePriority).toBe(0);
    expect(item.jumpedAt).toBeNull();
    expect(item.prepareState).toBeNull();
    expect(item.chainId).toBeNull();
    expect(item.swapIndex).toBe(0);
    expect(item.swapReason).toBeNull();
    expect(item.healthDetails).toBeNull();
    expect(item.strikes).toBe(0);
  });

  it('reads an unknown prepare_state as "no preparation" instead of failing the list', () => {
    expect(mapQueueItem(queueRow({ prepare_state: 'from-the-future' })).prepareState).toBeNull();
  });

  it('throws on a state the plan does not know: it is not a value the api can serve', () => {
    expect(() => mapQueueItem(queueRow({ state: 'paused' }))).toThrow(/paused/);
  });
});

describe('mapQueueItemWithContext', () => {
  it('maps the aliased release columns and keeps an unknown seeder count unknown', () => {
    const item = mapQueueItemWithContext(contextRow());

    expect(item.seriesTitle).toBe('Yagate Kimi ni Naru');
    expect(item.release).toMatchObject({
      id: 3,
      seriesId: 7,
      indexer: 'nyaa',
      title: '[SubsPlease] Yagate - 01 (1080p)',
      seeders: null,
      category: '1_2',
      score: 90,
      verdict: 'accepted',
      reasons: ['subs'],
    });
    expect(item.release?.parsed).toEqual({ episode: 1 });
  });

  it('answers release: null when the release was deleted (ON DELETE SET NULL)', () => {
    const item = mapQueueItemWithContext(
      contextRow({
        release_id: null,
        release_pk: null,
        release_series_id: null,
        release_indexer: null,
        release_title: null,
        release_guid: null,
        release_info_hash: null,
        release_size: null,
        release_category: null,
        release_parsed: null,
        release_score: null,
        release_verdict: null,
        release_reasons: null,
        release_fetched_at: null,
      }),
    );

    expect(item.release).toBeNull();
    expect(item.seriesTitle).toBe('Yagate Kimi ni Naru');
  });

  it('fills the missing halves of a partially joined release with empty values', () => {
    const item = mapQueueItemWithContext(
      contextRow({ release_indexer: null, release_title: null, release_guid: null }),
    );

    expect(item.release).toMatchObject({ indexer: '', title: '', guid: '', parsed: {} });
  });
});

describe('mapQueueTransition', () => {
  it('decodes the creation row (no from-state) and a real edge', () => {
    const creation = mapQueueTransition({
      id: 1,
      queue_item_id: 'd1',
      from_state: null,
      to_state: 'queued',
      event_id: null,
      at: '2026-01-01T00:00:00.000Z',
    });
    const edge = mapQueueTransition({
      id: 2,
      queue_item_id: 'd1',
      from_state: 'queued',
      to_state: 'downloading',
      event_id: 42,
      at: '2026-01-01T00:01:00.000Z',
    });

    expect(creation).toEqual({ from: null, to: 'queued', eventId: null, at: creation.at });
    expect(edge).toMatchObject({ from: 'queued', to: 'downloading', eventId: 42 });
  });
});

describe('buildQueueItemRow', () => {
  it('writes every documented default for a bare insert', () => {
    const row = buildQueueItemRow({ seriesId: 7 }, 'queued', '2026-01-01T00:00:00.000Z');

    expect(row).toMatchObject({
      series_id: 7,
      release_id: null,
      season: 1,
      episodes: '[]',
      magnet: null,
      torrent_url: null,
      info_hash: null,
      state: 'queued',
      attempts: 0,
      last_error: null,
      removed_episodes: '[]',
      download_removed_at: null,
      paused_at: null,
      queue_priority: 0,
      jumped_at: null,
      prepare_state: null,
      prepare_error: null,
      chain_id: null,
      swap_index: 0,
      swap_reason: null,
      health_verdict: null,
      health_checked_at: null,
      health_details: null,
      strikes: 0,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    });
    expect(typeof row.id).toBe('string');
    expect(row.id).toHaveLength(36);
  });

  it('keeps the caller id and serialises the episodes it was given', () => {
    const row = buildQueueItemRow(
      { id: 'fixed-id', seriesId: 7, episodes: [1, 2], season: 2, attempts: 3 },
      'downloading',
      '2026-01-01T00:00:00.000Z',
    );

    expect(row.id).toBe('fixed-id');
    expect(row.episodes).toBe('[1,2]');
    expect(row.season).toBe(2);
    expect(row.attempts).toBe(3);
    expect(row.state).toBe('downloading');
  });
});
