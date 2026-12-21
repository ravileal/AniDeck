import { describe, expect, it } from 'vitest';
import { transferBadge, transferOf } from '../../api/transfer';
import type { TorrentProgressDTO } from '../../api/types';
import type { TvEpisodeRow } from './row';
import {
  INICIANDO_DOWNLOAD_COPY,
  statusTagOf,
  withStatusTag,
  type EpisodeStatusTag,
  type StatusTagPending,
} from './statusTag';

const row = (card: TvEpisodeRow['card'], monitored = false): TvEpisodeRow =>
  ({ card, monitored }) as unknown as TvEpisodeRow;

const downloading = {
  kind: 'downloading',
  percent: 42,
  cancelable: true,
  playable: true,
  transfer: { kind: 'moving', percent: 42 },
} as const;

const LABEL = 'S04E01, Episódio 1, baixando 42%';
const DOWNLOAD_WORD = 'baixando 42%';
const tagAt = (confirming: boolean, pending: StatusTagPending | null = null) =>
  statusTagOf(row(downloading), { removal: { active: false }, pending, confirming });
const confirmingVerdict = (transfer: {
  kind: 'stalled' | 'absent' | 'arrived';
  percent: number | null;
}) =>
  statusTagOf(
    row({
      kind: 'downloading',
      percent: transfer.percent ?? 0,
      cancelable: true,
      playable: false,
      transfer,
    }),
    { removal: { active: false }, pending: null, confirming: true },
  );

/** One download badge, its negative and its accessible name — the same four checks everywhere. */
const assertDownloadTag = (tag: EpisodeStatusTag): void => {
  expect(tag).toEqual({ text: DOWNLOAD_WORD, tone: 'progress' });
  expect(tag.text).not.toBe('cancelando');
  expect(withStatusTag(LABEL, tag)).toBe(LABEL);
  expect(withStatusTag(LABEL, tag)).not.toContain('cancelando');
};
const assertWord = (tag: EpisodeStatusTag, expected: string): void => {
  expect(tag.text).toBe(expected);
  expect(tag.text).not.toBe('cancelando');
};

describe('statusTagOf', () => {
  describe('S30 — the open question is not a cancellation', () => {
    /**
     * S30: `confirming` is the open question, not the cancellation. The first click only arms it;
     * the cancellation is born later as `pending {action:'cancel'}` (`useEpisodeActions.ts:237`).
     * This case used to pin `cancelando` on the first click — wrong by contract; now corrected.
     */
    it('keeps the download tag while the cancel question is open (1st click)', () => {
      assertDownloadTag(tagAt(true));
    });

    /** S30: the badge changes only on the confirmed cancellation — ANTES / DURANTE / DEPOIS. */
    it('paints cancelando only after the cancel is confirmed, not when the question opens', () => {
      // ANTES: no interaction, the row's own download word and a matching accessible name.
      assertDownloadTag(tagAt(false));
      // DURANTE: the question is open; the tag and the aria-label must still say what the row is.
      assertDownloadTag(tagAt(true));
      // DEPOIS: the confirmed action is the pending cancel; now the danger badge is right.
      const after = tagAt(false, { phase: 'queuing', action: 'cancel' });
      expect(after).toEqual({ text: 'cancelando', tone: 'danger' });
      expect(withStatusTag(LABEL, after)).toBe(`${LABEL}, cancelando`);
    });

    /** S30: an open (or timed-out) question never becomes a cancellation badge on other verdicts. */
    it('never paints cancelando for stalled/absent/arrived or for a timed-out question', () => {
      assertWord(confirmingVerdict({ kind: 'stalled', percent: 12 }), 'baixando 12%');
      assertWord(confirmingVerdict({ kind: 'absent', percent: null }), INICIANDO_DOWNLOAD_COPY);
      assertWord(confirmingVerdict({ kind: 'arrived', percent: 100 }), 'baixando 100%');
      // The question's timeout only closes it: no pending cancel, so the original word returns.
      assertWord(tagAt(false), DOWNLOAD_WORD);
      assertWord(
        statusTagOf(row({ kind: 'preparing', playable: false }), {
          removal: { active: false },
          pending: null,
          confirming: true,
        }),
        INICIANDO_DOWNLOAD_COPY,
      );
    });
  });

  it('keeps in-flight state when not confirming and no cancel pending', () => {
    expect(
      statusTagOf(row(downloading), {
        removal: { active: false },
        pending: null,
        confirming: false,
      }),
    ).toEqual({
      text: 'baixando 42%',
      tone: 'progress',
    });
  });

  it('shows cancelando when a cancel is pending (not error)', () => {
    expect(
      statusTagOf(row({ kind: 'preparing', playable: false }), {
        removal: { active: false },
        pending: { phase: 'queuing', action: 'cancel' },
      }),
    ).toEqual({ text: 'cancelando', tone: 'danger' });
  });

  it('shows baixando over Iniciando download when there is real transfer evidence', () => {
    expect(
      statusTagOf(
        row({
          kind: 'downloading',
          percent: 12,
          cancelable: true,
          playable: false,
          transfer: { kind: 'moving', percent: 12 },
        }),
        { removal: { active: false }, pending: null },
      ),
    ).toEqual({ text: 'baixando 12%', tone: 'progress' });

    // percent evidence even if transfer kind is not "moving"
    expect(
      statusTagOf(
        row({
          kind: 'downloading',
          percent: 5,
          cancelable: true,
          playable: false,
          transfer: { kind: 'stalled', percent: 5 },
        }),
        { removal: { active: false }, pending: null },
      ),
    ).toEqual({ text: 'baixando 5%', tone: 'progress' });

    // moving but no percent number => baixando (no fake percent)
    expect(
      statusTagOf(
        row({
          kind: 'downloading',
          percent: 0,
          cancelable: true,
          playable: false,
          transfer: { kind: 'moving', percent: null },
        }),
        { removal: { active: false }, pending: null },
      ),
    ).toEqual({ text: 'baixando', tone: 'progress' });
  });

  it('shows Iniciando download when downloading has no transfer evidence', () => {
    const tag = statusTagOf(
      row({
        kind: 'downloading',
        percent: 0,
        cancelable: true,
        playable: false,
        transfer: { kind: 'queued', percent: 0 },
      }),
      { removal: { active: false }, pending: null },
    );
    expect(tag).toEqual({ text: 'Iniciando download', tone: 'progress' });
    expect(tag.text).not.toBe('processando');
  });

  it('shows Iniciando download immediately when a download is pending (not ready to download)', () => {
    const queuing = statusTagOf(row({ kind: 'missing' }), {
      removal: { active: false },
      pending: { phase: 'queuing', action: 'download' },
    });
    expect(queuing).toEqual({ text: 'Iniciando download', tone: 'progress' });
    expect(queuing.text).not.toBe('processando');

    const waiting = statusTagOf(row({ kind: 'missing' }), {
      removal: { active: false },
      pending: { phase: 'waiting', action: 'download' },
    });
    expect(waiting).toEqual({ text: 'Iniciando download', tone: 'progress' });
    expect(waiting.text).not.toBe('processando');
  });

  it('keeps cancelando above the start copy and does not show it on download error', () => {
    expect(
      statusTagOf(row(downloading), {
        removal: { active: false },
        pending: { phase: 'waiting', action: 'cancel' },
      }),
    ).toEqual({ text: 'cancelando', tone: 'danger' });

    // a failed download pending must not be painted as Iniciando download
    expect(
      statusTagOf(row({ kind: 'missing' }), {
        removal: { active: false },
        pending: { phase: 'error', action: 'download' },
      }),
    ).toEqual({ text: 'pronto para baixar', tone: 'neutral' });
  });

  it('prefers real baixando evidence over a pending Iniciando download', () => {
    expect(
      statusTagOf(row(downloading), {
        removal: { active: false },
        pending: { phase: 'waiting', action: 'download' },
      }),
    ).toEqual({ text: 'baixando 42%', tone: 'progress' });
  });
});

/**
 * T27: the tag reads the verdict's share, so a 99,x% sample with bytes pending must say 99 —
 * the rounded 100 is not a finished download. The same verdict at `leftBytes <= 0` may say 100.
 */
describe('99,x% with bytes pending — the tag reads the verdict', () => {
  it('prints 99% from a real 99,6% sample with bytes left, and 100% only once the bytes are in', () => {
    const torrent = (overrides: Partial<TorrentProgressDTO> = {}): TorrentProgressDTO => ({
      infoHash: '7345fecf5768f2065ba59ce92f5c131345c2ea11',
      name: 'Super no Ura de Yani Suu Futari',
      percent: 99.6,
      rateDownload: 500_000,
      rateUpload: 0,
      etaSeconds: 12,
      status: 4,
      leftBytes: 1_024,
      totalBytes: 1_000_000,
      downloadedBytes: 998_976,
      downloadDir: '/downloads/anime',
      error: 0,
      errorString: '',
      ...overrides,
    });
    const tagFor = (sample: TorrentProgressDTO) => {
      const transfer = transferOf({ state: 'published', phase: 'downloading', sample });
      return statusTagOf(
        row({
          kind: 'downloading',
          percent: transfer.percent ?? 0,
          cancelable: true,
          playable: false,
          transfer,
        }),
        { removal: { active: false }, pending: null },
      );
    };

    expect(tagFor(torrent())).toEqual({ text: 'baixando 99%', tone: 'progress' });
    expect(tagFor(torrent({ leftBytes: 0, rateDownload: 0, status: 5 }))).toEqual({
      text: 'baixando 100%',
      tone: 'progress',
    });
  });
});

/**
 * S28 negatives: the start copy belongs to the hand-over, never to a torrent the client has already
 * judged — a stalled or arrived share keeps its own words, and a failed pending verb stays neutral.
 */
describe('the canonical start copy', () => {
  it('is the exact word every hand-over branch prints', () => {
    expect(INICIANDO_DOWNLOAD_COPY).toBe('Iniciando download');
    expect(
      statusTagOf(
        row({
          kind: 'downloading',
          percent: 0,
          cancelable: true,
          playable: false,
          transfer: { kind: 'queued', percent: 0 },
        }),
        { removal: { active: false }, pending: null },
      ).text,
    ).toBe(INICIANDO_DOWNLOAD_COPY);
    expect(
      statusTagOf(row({ kind: 'preparing', playable: false }), {
        removal: { active: false },
        pending: null,
      }).text,
    ).toBe(INICIANDO_DOWNLOAD_COPY);
    expect(
      statusTagOf(row({ kind: 'missing' }), {
        removal: { active: false },
        pending: { phase: 'queuing', action: 'download' },
      }).text,
    ).toBe(INICIANDO_DOWNLOAD_COPY);
  });
});

describe('the start copy never replaces a judged transfer or a failed pending action', () => {
  const judged = (kind: 'stalled' | 'arrived', percent: number) => {
    const tag = statusTagOf(
      row({
        kind: 'downloading',
        percent,
        cancelable: true,
        playable: false,
        transfer: { kind, percent },
      }),
      { removal: { active: false }, pending: null },
    );
    expect(tag.text).toBe(`baixando ${percent}%`);
    expect(tag.text).not.toBe('Iniciando download');
  };

  it('keeps baixando N% for a stalled and for an arrived torrent with a known share', () => {
    judged('stalled', 12);
    judged('arrived', 100);
  });

  it('keeps the verdict badges of stalled/absent/arrived instead of the start copy', () => {
    expect(transferBadge({ kind: 'stalled', percent: 12 })).toBe('Parado');
    expect(transferBadge({ kind: 'absent', percent: null })).toBe('Torrent ausente');
    expect(transferBadge({ kind: 'arrived', percent: 100 })).toBe('Concluído');
    expect(transferBadge({ kind: 'stalled', percent: 12 })).not.toBe('Iniciando download');
    expect(transferBadge({ kind: 'absent', percent: null })).not.toBe('Iniciando download');
    expect(transferBadge({ kind: 'arrived', percent: 100 })).not.toBe('Iniciando download');
  });

  it('never paints the start copy on a failed download or a confirmed cancellation', () => {
    const failed = statusTagOf(row({ kind: 'missing' }), {
      removal: { active: false },
      pending: { phase: 'error', action: 'download' },
    });
    expect(failed.text).toBe('pronto para baixar');
    expect(failed.text).not.toBe('Iniciando download');

    // S30: a confirmed cancellation is the pending cancel action; `confirming: true` is only the
    // open question and is pinned to the download word in the S30 test above.
    const canceling = statusTagOf(row(downloading), {
      removal: { active: false },
      pending: { phase: 'queuing', action: 'cancel' },
    });
    expect(canceling.text).toBe('cancelando');
    expect(canceling.text).not.toBe('Iniciando download');
  });
});

describe('spec 58 M-1 — file-missing reason has its own tag', () => {
  const failedWithFile = (reason: string): TvEpisodeRow['card'] => ({
    kind: 'failed',
    reason,
    retryable: false,
    hasFile: true,
  });

  it.each(['file_missing', 'no_file'])(
    'paints arquivo ausente for %s with a file row, never player indisponível',
    (reason) => {
      const tag = statusTagOf(row(failedWithFile(reason)), {
        removal: { active: false },
        pending: null,
      });
      expect(tag).toEqual({ text: 'arquivo ausente', tone: 'danger' });
      expect(tag.text).not.toBe('player indisponível');
    },
  );

  it('keeps player indisponível for a genuine player failure', () => {
    const tag = statusTagOf(row(failedWithFile('player_unavailable')), {
      removal: { active: false },
      pending: null,
    });
    expect(tag).toEqual({ text: 'player indisponível', tone: 'danger' });
  });
});
