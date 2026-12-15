import { describe, expect, it } from 'vitest';
import type { QueuePhase, QueueState, TorrentProgressDTO } from './types';
import {
  isMoving,
  isWaitingInQueue,
  TRANSMISSION_DOWNLOAD_WAIT,
  ringPercent,
  transferBadge,
  transferOf,
  transferSentence,
} from './transfer';
import { transferForEpisode } from './transferJoin';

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

  it('is queued when the client holds it in its download queue (status 3)', () => {
    expect(
      facts('published', 'downloading', {
        sample: sample({ status: TRANSMISSION_DOWNLOAD_WAIT, leftBytes: 1_000 }),
      }),
    ).toEqual({ kind: 'queued', percent: 43 });
  });

  it('is arrived when the client already has every byte, even at status 3', () => {
    expect(
      facts('published', 'downloading', {
        sample: sample({ status: TRANSMISSION_DOWNLOAD_WAIT, leftBytes: 0 }),
      }),
    ).toEqual({ kind: 'arrived', percent: 43 });
  });

  it('does not read a stale rate: a stopped torrent (status 0) is stalled', () => {
    expect(
      facts('published', 'downloading', {
        sample: sample({ status: 0, rateDownload: 900, leftBytes: 1_000 }),
      }),
    ).toEqual({ kind: 'stalled', percent: 43 });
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

  it('lets the client speak for a published row the phase still calls `queued`', () => {
    // The regression: a bulk grab never went through the player, so the api hands `phase: 'queued'`
    // and the row used to answer `not_started` even with the torrent moving in the client.
    expect(
      facts('published', 'queued', { sample: sample({ status: 4, rateDownload: 900 }) }),
    ).toEqual({ kind: 'moving', percent: 43 });
    expect(facts('published', 'queued', { sample: sample({ status: 3, leftBytes: 10 }) })).toEqual({
      kind: 'queued',
      percent: 43,
    });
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

  it('says Fila de download for the client queue, without a percent', () => {
    expect(transferBadge({ kind: 'queued', percent: 43 })).toBe('Fila de download');
    expect(transferSentence({ kind: 'queued', percent: 43 })).toBe('Fila de download');
  });

  it('treats the client queue and the api pre-client phase as waiting, nothing else', () => {
    expect(isWaitingInQueue({ kind: 'queued', percent: 1 })).toBe(true);
    expect(isWaitingInQueue({ kind: 'not_started', percent: null })).toBe(true);
    expect(isWaitingInQueue({ kind: 'undetermined', percent: null })).toBe(false);
    expect(isWaitingInQueue({ kind: 'absent', percent: null })).toBe(false);
    expect(isWaitingInQueue(null)).toBe(false);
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

describe('ringPercent — the share the download button may paint', () => {
  it('paints a moving or stalled transfer at the share the client reported', () => {
    expect(ringPercent({ kind: 'moving', percent: 42 })).toBe(42);
    // A torrent with no peers yet keeps the share it already reached.
    expect(ringPercent({ kind: 'stalled', percent: 0 })).toBe(0);
  });

  it('paints nothing for a wait, an arrival or a settled row', () => {
    // The tag is the wait's carrier: a queue has no progress to draw.
    expect(ringPercent({ kind: 'queued', percent: 43 })).toBeNull();
    expect(ringPercent({ kind: 'not_started', percent: null })).toBeNull();
    // Every byte arrived: an arc at 100 % would keep claiming a download that ended.
    expect(ringPercent({ kind: 'arrived', percent: 100 })).toBeNull();
    expect(ringPercent({ kind: 'absent', percent: null })).toBeNull();
    expect(ringPercent({ kind: 'undetermined', percent: null })).toBeNull();
    expect(ringPercent({ kind: 'settled', percent: null })).toBeNull();
    expect(ringPercent(null)).toBeNull();
  });
});

describe('an absent or unknown phase never invents a wait', () => {
  it('does not read the tracker published state as a place in the client queue', () => {
    // `published` means "handed to the client", not "waiting for a slot": without a phase and
    // without a sample nobody proved a wait, so the tag must not be printed.
    expect(transferOf({ state: 'published', phase: null, clientKnown: true })).toEqual({
      kind: 'absent',
      percent: null,
    });
    expect(transferOf({ state: 'published', phase: null })).toEqual({
      kind: 'undetermined',
      percent: null,
    });
    // A real wait still reads as one.
    expect(transferOf({ state: 'queued', phase: null })).toEqual({
      kind: 'not_started',
      percent: null,
    });
  });

  it('ignores a phase token this client does not know and falls back to the state', () => {
    const unknown = 'paused-by-a-newer-api' as QueuePhase;
    expect(transferOf({ state: 'downloading', phase: unknown })).toEqual({
      kind: 'undetermined',
      percent: null,
    });
    // The state still proves the wait it can prove.
    expect(transferOf({ state: 'queued', phase: unknown }).kind).toBe('not_started');
  });
});

/**
 * T27: 99,x % is still a download in flight. `Math.round` used to turn it into 100 and the rounded
 * 100 was itself read as proof of arrival, so the tag and the arc painted a finished download over
 * a live one. The raw sample — `leftBytes`, not the displayed share — owns that decision.
 */
describe('99,x% with bytes pending — 100 belongs only to a finished download', () => {
  const nearlyDone = (overrides: Partial<TorrentProgressDTO> = {}): TorrentProgressDTO =>
    sample({ percent: 99.6, leftBytes: 1_024, rateDownload: 500_000, status: 4, ...overrides });

  it('ANTES: no sample → no percent and no arc', () => {
    const verdict = transferOf({ state: 'published', phase: 'downloading' });
    expect(verdict).toEqual({ kind: 'undetermined', percent: null });
    expect(ringPercent(verdict)).toBeNull();
  });

  it('DURANTE: 99,6% moving with bytes left → 99, never arrived, never 100', () => {
    const verdict = transferOf({ state: 'published', phase: 'downloading', sample: nearlyDone() });
    expect(verdict.kind).toBe('moving');
    expect(verdict.percent).toBe(99);
    expect(verdict.kind).not.toBe('arrived');
    expect(verdict.percent).not.toBe(100);
    expect(ringPercent(verdict)).toBe(99);
  });

  it('DURANTE: the same 99,6% stalled at zero rate stays at 99, never arrived', () => {
    const verdict = transferOf({
      state: 'published',
      phase: 'downloading',
      sample: nearlyDone({ rateDownload: 0 }),
    });
    expect(verdict.kind).toBe('stalled');
    expect(verdict.percent).toBe(99);
    expect(verdict.kind).not.toBe('arrived');
    expect(ringPercent(verdict)).toBe(99);
  });

  it('DEPOIS: 99,6% with nothing left really arrived at 100', () => {
    const verdict = transferOf({
      state: 'published',
      phase: 'downloading',
      sample: nearlyDone({ leftBytes: 0, rateDownload: 0, status: 5 }),
    });
    expect(verdict).toEqual({ kind: 'arrived', percent: 100 });
  });

  it('NEGATIVO: a stale 100% reading with bytes left is not an arrival', () => {
    const verdict = transferOf({
      state: 'published',
      phase: 'downloading',
      sample: nearlyDone({ percent: 100, leftBytes: 512, rateDownload: 1_000 }),
    });
    expect(verdict.kind).toBe('moving');
    expect(verdict.percent).toBe(99);
    expect(verdict.kind).not.toBe('arrived');
  });
});
