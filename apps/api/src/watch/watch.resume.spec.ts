import { describe, expect, it } from 'vitest';
import type { QueueItem } from '../db/types.js';
import type { EpisodeDto } from '../series/series.dto.js';
import { resumeFactsOf } from './watch.resume.js';

/**
 * The facts a `resume` answer carries (T71): the torrent key, the phase the screen reads, the
 * magnet and whether the preparation claims the row. The optional chains — a synthetic episode has
 * no `download`, a queue row can be gone — are the whole point of the extraction, so they are
 * asserted here.
 */

const episode = (overrides: Partial<EpisodeDto> = {}): EpisodeDto =>
  ({
    id: 11,
    seriesId: 3,
    season: 1,
    number: 5,
    title: 'The Rose Prince',
    monitored: true,
    hasFile: false,
    download: {
      queueItemId: 'q-1',
      state: 'downloading',
      infoHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      phase: 'downloading',
      prepareError: null,
      lastError: null,
    },
    ...overrides,
  }) as unknown as EpisodeDto;

const row = (overrides: Partial<QueueItem> = {}): QueueItem =>
  ({
    id: 'q-1',
    infoHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    magnet: 'magnet:?xt=urn:btih:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    prepareState: 'ready',
    ...overrides,
  }) as unknown as QueueItem;

describe('resumeFactsOf — the row is the answer', () => {
  it('prefers the episode’s own infohash and phase over the row’s', () => {
    const facts = resumeFactsOf(episode(), row());

    expect(facts.infoHash).toBe('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    expect(facts.phase).toBe('downloading');
    expect(facts.claim).toBe(false);
  });

  it('derives the phase from the state and the preparation when the episode carries none', () => {
    const facts = resumeFactsOf(
      episode({
        download: {
          queueItemId: 'q-1',
          state: 'queued',
          infoHash: null,
          phase: undefined,
        } as never,
      }),
      row({ prepareState: 'ready' }),
    );

    expect(facts.phase).toBe('downloading');
    expect(facts.infoHash).toBe('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
  });

  it('claims the row while it waits for its first preparation', () => {
    const facts = resumeFactsOf(
      episode({ download: { queueItemId: 'q-1', state: 'queued', infoHash: null } as never }),
      row({ prepareState: 'preparing' }),
    );

    expect(facts.claim).toBe(true);
  });

  it('keeps the preparation failure as the reason', () => {
    const facts = resumeFactsOf(
      episode({
        download: {
          queueItemId: 'q-1',
          state: 'queued',
          infoHash: null,
          phase: 'failed',
          prepareError: 'player_unavailable',
          lastError: null,
        } as never,
      }),
      row({ prepareState: 'failed' }),
    );

    expect(facts.reason).toBe('player_unavailable');
    expect(facts.claim).toBe(true);
  });

  it('builds the magnet from the row when it carries one, and answers none without a hash', () => {
    const fromRow = resumeFactsOf(
      episode({ download: null }),
      row({
        infoHash: null,
        magnet: 'magnet:?xt=urn:btih:cccccccccccccccccccccccccccccccccccccccc',
      }),
    );
    expect(fromRow.magnet).toContain('urn:btih:cccc');

    const nothing = resumeFactsOf(episode({ download: null }), null);
    expect(nothing.magnet).toBeNull();
    expect(nothing.phase).toBe('queued');
  });
});
