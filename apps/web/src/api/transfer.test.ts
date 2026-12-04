import { describe, expect, it } from 'vitest';
import type { QueuePhase, QueueState, TorrentProgressDTO } from './types';
import {
  isMoving,
  transferBadge,
  transferForEpisode,
  transferOf,
  transferSentence,
} from './transfer';

/**
 * The truth table of "is this really downloading?".
 *
 * The defect this pins: every screen printed "Baixando" from `QueueState`, and `published` is
 * written as soon as the torrent is handed to the client — measured on the sandbox with a
 * `published` row whose infohash Transmission did not hold at all, nine episodes with no file.
 * Only the client's own sample (`rateDownload`, `leftBytes`) may claim a transfer.
 */

const sample = (overrides: Partial<TorrentProgressDTO> = {}): TorrentProgressDTO => ({
  infoHash: '7345fecf5768f2065ba59ce92f5c131345c2ea11',
  name: 'Super no Ura de Yani Suu Futari',
  percent: 42.7,
  rateDownload: 1_250_000,
  rateUpload: 0,
  etaSeconds: 300,
  status: 4,
  leftBytes: 1_000,
  totalBytes: 2_000,
  downloadedBytes: 1_000,
  downloadDir: '/downloads/anime',
  error: 0,
  errorString: '',
  ...overrides,
});

const facts = (
  state: QueueState,
  phase: QueuePhase | null,
  overrides: { sample?: TorrentProgressDTO | null; clientKnown?: boolean } = {},
): ReturnType<typeof transferOf> => transferOf({ state, phase, ...overrides });

describe('transferOf — what proves a transfer', () => {
  it('is moving only with bytes left and a read rate', () => {
    expect(facts('published', 'downloading', { sample: sample() })).toEqual({
      kind: 'moving',
      percent: 43,
    });
  });

  it('is stalled when the client holds bytes left but reports no read rate', () => {
    expect(facts('published', 'downloading', { sample: sample({ rateDownload: 0 }) })).toEqual({
      kind: 'stalled',
      percent: 43,
    });
  });

  it('is arrived on a complete torrent the import never took', () => {
    expect(
      facts('published', 'downloading', { sample: sample({ percent: 100, leftBytes: 0 }) }),
    ).toEqual({ kind: 'arrived', percent: 100 });
  });

  it('is absent when the upstream is live and does not name the torrent', () => {
    expect(facts('published', 'downloading', { clientKnown: true })).toEqual({
      kind: 'absent',
      percent: null,
    });
  });

  it('is undetermined when nobody could be asked — silence is not absence', () => {
    expect(facts('published', 'downloading')).toEqual({ kind: 'undetermined', percent: null });
    expect(facts('published', 'downloading', { clientKnown: false })).toEqual({
      kind: 'undetermined',
      percent: null,
    });
  });

  it('never claims a transfer before the client owns the torrent', () => {
    expect(facts('published', 'preparing')).toEqual({ kind: 'not_started', percent: null });
    expect(facts('queued', 'queued')).toEqual({ kind: 'not_started', percent: null });
  });

  it('is settled for every terminal state, whatever an old torrent is doing', () => {
    for (const state of ['imported', 'failed', 'cancelled', 'swapped'] as const) {
      // A seeding torrent at 100 % is not a download: the row is past it.
      expect(facts(state, state, { sample: sample({ percent: 100, leftBytes: 0 }) })).toEqual({
        kind: 'settled',
        percent: null,
      });
    }
    expect(facts('importing', 'importing')).toEqual({ kind: 'settled', percent: null });
  });

  it('reads the phase, not the legacy state, while the api folds preparation in', () => {
    expect(facts('published', 'queued')).toEqual({ kind: 'not_started', percent: null });
    expect(facts('published', 'preparing')).toEqual({ kind: 'not_started', percent: null });
    expect(facts('published', 'downloading', { sample: sample() }).kind).toBe('moving');
  });
});

describe('the words', () => {
  it('says Baixando only for a moving transfer', () => {
    expect(transferBadge({ kind: 'moving', percent: 42 })).toBe('Baixando');
    expect(transferBadge({ kind: 'stalled', percent: 42 })).toBe('Parado');
    expect(transferBadge({ kind: 'arrived', percent: 100 })).toBe('Concluído');
    expect(transferBadge({ kind: 'absent', percent: null })).toBe('Torrent ausente');
    expect(transferBadge({ kind: 'undetermined', percent: null })).toBe('Sem confirmação');
    expect(transferBadge({ kind: 'not_started', percent: null })).toBeNull();
    expect(transferBadge({ kind: 'settled', percent: null })).toBeNull();
  });

  it('prints a sentence that says what is true, with the percent only where it is proven', () => {
    expect(transferSentence({ kind: 'moving', percent: 42 })).toBe('Baixando 42%');
    expect(transferSentence({ kind: 'stalled', percent: 42 })).toBe(
      'Não está baixando · parado em 42%',
    );
    expect(transferSentence({ kind: 'arrived', percent: 100 })).toBe(
      'Download concluído · aguardando importação',
    );
    expect(transferSentence({ kind: 'absent', percent: null })).toBe(
      'Não está baixando · o torrent não está no cliente',
    );
    expect(transferSentence({ kind: 'undetermined', percent: null })).toBe(
      'Sem confirmação do cliente de download',
    );
    // The state's own word is already true here; the transfer has nothing to add.
    expect(transferSentence({ kind: 'not_started', percent: null })).toBeNull();
    expect(transferSentence({ kind: 'settled', percent: null })).toBeNull();
    expect(transferSentence(null)).toBeNull();
  });

  it('tells a moving verdict from everything else', () => {
    expect(isMoving({ kind: 'moving', percent: 1 })).toBe(true);
    expect(isMoving({ kind: 'stalled', percent: 1 })).toBe(false);
    expect(isMoving(null)).toBe(false);
  });
});

describe('transferForEpisode — the join the screens use', () => {
  const row = {
    series: { id: 3 },
    season: 1,
    episodes: [2, 3, 4],
    state: 'published' as const,
    phase: 'downloading' as const,
    source: { infoHash: sample().infoHash },
  };

  it('answers for every episode a pack covers', () => {
    const torrents = new Map([[sample().infoHash, sample()]]);
    for (const number of [2, 3, 4]) {
      expect(transferForEpisode([row], torrents, { seriesId: 3, season: 1, number }, true)).toEqual(
        { kind: 'moving', percent: 43 },
      );
    }
  });

  it('answers absent when the client holds no such torrent', () => {
    expect(
      transferForEpisode([row], new Map(), { seriesId: 3, season: 1, number: 2 }, true),
    ).toEqual({ kind: 'absent', percent: null });
  });

  it('answers null when no row covers the episode', () => {
    expect(
      transferForEpisode([row], new Map(), { seriesId: 3, season: 1, number: 9 }, true),
    ).toBeNull();
    expect(
      transferForEpisode([row], new Map(), { seriesId: 4, season: 1, number: 2 }, true),
    ).toBeNull();
  });
});
