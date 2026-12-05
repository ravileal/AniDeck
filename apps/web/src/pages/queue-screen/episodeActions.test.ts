import { describe, expect, it } from 'vitest';
import type { EpisodeDTO } from '../../api/types';
import { episodeFixture } from '../../../test/seriesFixtures';
import { deriveEpisodeActionsState } from './episodeActions';
import type { EpisodeActionsInput } from './episodeActions';

/**
 * The row's one state and the verb it owns, with the download client's queue folded in.
 *
 * `status: 'downloading'` only means a queue row covers the episode; the client's own verdict
 * (`transferOf`) says whether the torrent is waiting in its queue. A waiting row offers the jump
 * and nothing to watch; a jumped row is a normal download again (T-jumpq).
 */

const episode = (overrides: Partial<EpisodeDTO> = {}): EpisodeDTO =>
  episodeFixture({
    id: 21,
    seriesId: 3,
    season: 1,
    number: 2,
    status: 'downloading',
    aired: true,
    download: {
      queueItemId: 'queue-2',
      state: 'published',
      infoHash: '7345fecf5768f2065ba59ce92f5c131345c2ea11',
      phase: 'downloading',
      prepareError: null,
      lastError: null,
      jumpedAt: null,
    },
    ...overrides,
  });

const input = (overrides: Partial<EpisodeActionsInput> = {}): EpisodeActionsInput => ({
  episode: episode(),
  code: 'E02',
  seriesTitle: 'Yagate Kimi ni Naru',
  finished: false,
  disabled: false,
  busy: false,
  removing: false,
  removed: false,
  armed: false,
  transfer: { kind: 'queued', percent: 43 },
  ...overrides,
});

describe('deriveEpisodeActionsState — waiting in the client queue', () => {
  it('offers the jump and nothing to watch while the client holds the torrent', () => {
    const state = deriveEpisodeActionsState(input());

    expect(state.kind).toBe('queued-download');
    expect(state.waiting).toBe(true);
    expect(state.primary).toBe('jump');
    expect(state.play).toBeNull();
  });

  it('treats the api pre-client phase as waiting too', () => {
    const state = deriveEpisodeActionsState(
      input({ transfer: { kind: 'not_started', percent: null } }),
    );

    expect(state.kind).toBe('queued-download');
    expect(state.primary).toBe('jump');
    expect(state.play).toBeNull();
  });

  it('returns to a normal download after the jump, with the cancel and the player', () => {
    const state = deriveEpisodeActionsState(
      input({
        episode: episode({
          download: { ...episode().download!, jumpedAt: '2026-12-04T20:00:00.000Z' },
        }),
      }),
    );

    expect(state.kind).toBe('downloading');
    expect(state.waiting).toBe(false);
    expect(state.primary).toBe('cancel');
    expect(state.play).not.toBeNull();
  });

  it('keeps the cancel once the client starts it (status 4, moving)', () => {
    const state = deriveEpisodeActionsState(input({ transfer: { kind: 'moving', percent: 43 } }));

    expect(state.kind).toBe('downloading');
    expect(state.primary).toBe('cancel');
    expect(state.play).not.toBeNull();
  });
});
