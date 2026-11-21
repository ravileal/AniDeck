import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  canCancel,
  canRetry,
  fetchQueueFiles,
  grabRelease,
  isTerminalQueueState,
  queueEpisodesLabel,
  queueIndexerLabel,
  queueRowStateLabel,
  queueRowStateTone,
  queueStateLabel,
  queueStateTone,
  queueTimelineTime,
  queueTranslationLabel,
  queueTranslationTitle,
  selectQueueFiles,
  torrentFileName,
} from './queue';
import {
  dominantSwapReason,
  newestSwap,
  parseQueueHistory,
  parseQueueSwaps,
  queueSwapProbeFacts,
  queueSwapReasonLabel,
} from './queueSwap';

/**
 * T9.12 presentation helpers used by the queue row: the indexer badge name and the local `HH:MM`
 * of a timeline entry (the full ISO value stays in the element's `title`).
 */

describe('queue state predicates and labels', () => {
  it('labels a cancelled item in Portuguese with a neutral tone', () => {
    expect(queueStateLabel('cancelled')).toBe('Cancelado');
    expect(queueStateTone('cancelled')).toBe('neutral');
    expect(queueStateTone('failed')).toBe('danger');
  });

  it('makes cancelled terminal but neither retryable nor cancellable', () => {
    expect(isTerminalQueueState('cancelled')).toBe(true);
    expect(canRetry('cancelled')).toBe(false);
    expect(canCancel('cancelled')).toBe(false);
    expect(canRetry('failed')).toBe(true);
    expect(canCancel('downloading')).toBe(true);
  });
});

describe('queueEpisodesLabel (T26.2)', () => {
  it('leads with the season and the episode number', () => {
    expect(queueEpisodesLabel(1, [3])).toBe('S01E03');
  });

  it('names the span of a pack from its first to its last episode', () => {
    expect(queueEpisodesLabel(1, [3, 1, 2])).toBe('S01E01-E03');
    expect(queueEpisodesLabel(2, [12])).toBe('S02E12');
  });

  it('says only the season when the whole season was grabbed', () => {
    expect(queueEpisodesLabel(1, [])).toBe('S01');
  });
});

describe('queueTranslationLabel (T26.2)', () => {
  it('stamps the delivery time when the subtitles arrived', () => {
    const at = '2026-10-30T03:25:00.000Z';
    const date = new Date(at);
    const expected = `Traduzido ${String(date.getHours()).padStart(2, '0')}:${String(
      date.getMinutes(),
    ).padStart(2, '0')}`;

    expect(queueTranslationLabel({ status: 'ok', at, reason: null, progress: 100 })).toBe(expected);
  });

  it('states a skip and a failure without a time, because neither is a moment', () => {
    expect(
      queueTranslationLabel({
        status: 'skipped',
        at: '2026-10-30T03:25:00.000Z',
        reason: null,
        progress: null,
      }),
    ).toBe('Tradução pulada');
    expect(
      queueTranslationLabel({
        status: 'failure',
        at: '2026-10-30T03:25:00.000Z',
        reason: 'ffmpeg_exit_1',
        progress: null,
      }),
    ).toBe('Tradução falhou');
  });

  it('reads a pass in flight as its own progress, so the row is not silent (T27)', () => {
    expect(
      queueTranslationLabel({
        status: 'translating',
        at: '2026-10-30T03:25:00.000Z',
        reason: null,
        progress: 45,
      }),
    ).toBe('Traduzindo 45%');
  });
});

describe('queueTranslationTitle (T27)', () => {
  it('puts the delivery moment, the measured share and the reason on the hover line', () => {
    expect(
      queueTranslationTitle({
        status: 'ok',
        at: '2026-10-30T03:25:00.000Z',
        reason: null,
        progress: 100,
      }),
    ).toBe('2026-10-30T03:25:00.000Z · 100%');
    expect(
      queueTranslationTitle({
        status: 'failure',
        at: '2026-10-30T03:25:00.000Z',
        reason: 'ffmpeg_exit_1',
        progress: 45,
      }),
    ).toBe('2026-10-30T03:25:00.000Z · 45% · ffmpeg_exit_1');
  });

  it('omits the share the api did not measure instead of printing a zero', () => {
    expect(
      queueTranslationTitle({
        status: 'skipped',
        at: '2026-10-30T03:25:00.000Z',
        reason: null,
        progress: null,
      }),
    ).toBe('2026-10-30T03:25:00.000Z');
  });
});

describe('queueIndexerLabel', () => {
  it('capitalises the feed name', () => {
    expect(queueIndexerLabel('nyaa')).toBe('Nyaa');
    expect(queueIndexerLabel('tokyotosho')).toBe('Tokyotosho');
  });

  it('leaves an empty name empty', () => {
    expect(queueIndexerLabel('')).toBe('');
  });
});

describe('queueTimelineTime', () => {
  it('formats a timestamp as HH:MM in local time', () => {
    const at = '2026-10-30T03:05:00.000Z';
    const date = new Date(at);
    const expected = `${String(date.getHours()).padStart(2, '0')}:${String(
      date.getMinutes(),
    ).padStart(2, '0')}`;

    expect(queueTimelineTime(at)).toBe(expected);
    expect(queueTimelineTime(at)).toMatch(/^\d{2}:\d{2}$/);
  });

  it('falls back to the raw value instead of printing NaN', () => {
    expect(queueTimelineTime('not-a-date')).toBe('not-a-date');
  });
});

describe('torrentFileName', () => {
  it('returns the last path segment', () => {
    expect(torrentFileName('Yagate Kimi ni Naru/Season 1/Yagate Kimi ni Naru - 01.mkv')).toBe(
      'Yagate Kimi ni Naru - 01.mkv',
    );
    expect(torrentFileName('Yagate Kimi ni Naru - 01.mkv')).toBe('Yagate Kimi ni Naru - 01.mkv');
  });

  it('accepts Windows separators and never returns an empty label', () => {
    expect(torrentFileName('Season 1\\Episode 01.mkv')).toBe('Episode 01.mkv');
    expect(torrentFileName('')).toBe('');
  });
});

interface FakeResponseInit {
  status?: number;
  body?: unknown;
}

const jsonResponse = ({ status = 200, body }: FakeResponseInit = {}): Response => {
  const text = body === undefined ? '' : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => text,
  } as unknown as Response;
};

const stubFetch = (response: Response): ReturnType<typeof vi.fn> => {
  const mock = vi.fn(async () => response);
  vi.stubGlobal('fetch', mock);
  return mock;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('grabRelease selection', () => {
  it('posts the season and episodes a click asked for', async () => {
    const fetchMock = stubFetch(jsonResponse({ status: 202, body: { id: 'queue-1' } }));

    await grabRelease(420, { season: 1, episodes: [3] });

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/api/v1/queue');
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ releaseId: 420, season: 1, episodes: [3] });
  });

  it('posts only the release id for a season grab', async () => {
    const fetchMock = stubFetch(jsonResponse({ status: 202, body: { id: 'queue-1' } }));

    await grabRelease(420);

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({ releaseId: 420 });
  });
});

describe('pack-file endpoints', () => {
  it('fetchQueueFiles GETs the files route', async () => {
    const fetchMock = stubFetch(
      jsonResponse({
        body: [{ index: 0, name: 'ep 01.mkv', size: 100, bytesCompleted: 0, wanted: true }],
      }),
    );

    await expect(fetchQueueFiles('queue-1')).resolves.toEqual([
      { index: 0, name: 'ep 01.mkv', size: 100, bytesCompleted: 0, wanted: true },
    ]);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/api/v1/queue/queue-1/files');
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect((init.method ?? 'GET').toUpperCase()).toBe('GET');
  });

  it('selectQueueFiles POSTs the wanted array', async () => {
    const fetchMock = stubFetch(
      jsonResponse({ status: 202, body: { downloadId: 'q', files: [0, 2] } }),
    );

    await expect(selectQueueFiles('queue-1', [2, 0])).resolves.toEqual({
      downloadId: 'q',
      files: [0, 2],
    });
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/api/v1/queue/queue-1/files');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ wanted: [2, 0] });
  });
});

/**
 * T28.4 — swap vocabulary and the defensive parsing of the two payloads. A reason the web does not
 * know keeps its wire token instead of inventing a label; an unreadable chain throws so the modal
 * can offer its retry.
 */
describe('queue swap helpers (T28.4)', () => {
  it('labels every known reason in PT-BR', () => {
    expect(queueSwapReasonLabel('no_peers')).toBe('sem peers');
    expect(queueSwapReasonLabel('idle')).toBe('parado');
    expect(queueSwapReasonLabel('missing')).toBe('torrent sumiu');
    expect(queueSwapReasonLabel('no_candidate')).toBe('sem candidato');
    expect(queueSwapReasonLabel('manual')).toBe('troca manual');
  });

  it('shows an unknown reason verbatim instead of inventing one', () => {
    expect(queueSwapReasonLabel('tracker_blocked')).toBe('tracker_blocked');
  });

  /**
   * T71: the row's phase, not its state, says what a waiting download is doing. `published` means
   * "the hub delivered it", which is not "the bytes are coming" while the player is still accepting
   * the torrent — and a preparation failure keeps the same `published` state.
   */
  it('paints the phase over a state that would otherwise lie (T71)', () => {
    const preparing = { state: 'published' as const, pausedAt: null, phase: 'preparing' as const };
    const failed = { state: 'published' as const, pausedAt: null, phase: 'failed' as const };
    const downloading = {
      state: 'published' as const,
      pausedAt: null,
      phase: 'downloading' as const,
    };

    expect(queueRowStateLabel(preparing)).toBe('Preparando');
    expect(queueRowStateTone(preparing)).toBe('info');
    expect(queueRowStateLabel(failed)).toBe('Falhou');
    expect(queueRowStateTone(failed)).toBe('danger');
    expect(queueRowStateLabel(downloading)).toBe('Baixando');
    // A row that never went through a submission keeps the state's own word.
    expect(queueRowStateLabel({ state: 'published', pausedAt: null })).toBe('Baixando');
  });

  it('reads swapped as a terminal state that reads as a swap, not a failure', () => {
    expect(queueStateLabel('swapped')).toBe('Trocado');
    expect(queueStateTone('swapped')).toBe('neutral');
    expect(isTerminalQueueState('swapped')).toBe(true);
    expect(canRetry('swapped')).toBe(false);
    expect(canCancel('swapped')).toBe(false);
  });

  it('prints only the probe facts the payload carries', () => {
    expect(queueSwapProbeFacts(0, 540)).toBe('0 peers · 9 min parado');
    expect(queueSwapProbeFacts(1, 8)).toBe('1 peer · 8 s parado');
    expect(queueSwapProbeFacts(null, null)).toBe('');
  });

  it('parses a history payload and throws on an unknown shape', () => {
    const parsed = parseQueueHistory({
      chainId: 'chain-1',
      items: [
        {
          id: 'torrent-1',
          state: 'swapped',
          infoHash: null,
          title: 'Release',
          indexer: 'nyaa',
          season: 1,
          episodes: [3],
          swapIndex: 0,
          swapReason: 'no_peers',
          createdAt: '2026-10-31T18:01:00.000Z',
          updatedAt: '2026-10-31T18:10:00.000Z',
          health: null,
        },
      ],
      swaps: [],
    });

    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]?.swapReason).toBe('no_peers');

    expect(() => parseQueueHistory({ items: [] })).toThrow(/Resposta inesperada/);
    expect(() =>
      parseQueueHistory({
        items: [
          {
            id: 'torrent-1',
            state: 'teleported',
            title: 'Release',
            indexer: 'nyaa',
            season: 1,
            episodes: [3],
            swapIndex: 0,
            swapReason: null,
            createdAt: '2026-10-31T18:01:00.000Z',
            updatedAt: '2026-10-31T18:10:00.000Z',
            health: null,
          },
        ],
        swaps: [],
      }),
    ).toThrow(/Resposta inesperada/);
  });

  it('parses the swaps report and throws when the list is missing', () => {
    const parsed = parseQueueSwaps({
      sinceHours: 24,
      count: 1,
      swaps: [
        {
          id: 'swap-1',
          at: '2026-10-31T18:10:00.000Z',
          reason: 'no_peers',
          seriesId: 7,
          seriesTitle: 'Yagate Kimi ni Naru',
          season: 1,
          episodes: [3],
          chainId: 'chain-1',
          downloadId: 'row-1',
          from: { infoHash: null, title: 'Old', indexer: 'nyaa' },
          to: { infoHash: null, title: 'New', indexer: 'nyaa' },
        },
      ],
    });

    expect(parsed.count).toBe(1);
    expect(parsed.swaps[0]?.downloadId).toBe('row-1');

    expect(() => parseQueueSwaps({ sinceHours: 24 })).toThrow(/Resposta inesperada/);
    expect(() => parseQueueSwaps(null)).toThrow(/Resposta inesperada/);
  });

  it('keeps a swap whose chain ended without a candidate', () => {
    const entry = (id: string, to: unknown) => ({
      id,
      at: '2026-10-31T18:10:00.000Z',
      reason: id === 'swap-end' ? 'no_candidate' : 'no_peers',
      seriesId: 2,
      seriesTitle: 'Tokyo Revengers',
      season: 4,
      episodes: [7],
      chainId: 'chain-1',
      downloadId: 'row-1',
      from: { infoHash: 'aa', title: 'Dropped', indexer: 'nyaa' },
      to,
    });

    const report = parseQueueSwaps({
      sinceHours: 24,
      count: 2,
      swaps: [
        entry('swap-end', null),
        entry('swap-ok', { infoHash: 'bb', title: 'Next', indexer: 'nyaa' }),
      ],
    });

    expect(report.count).toBe(2);
    expect(report.swaps[0]?.to).toBeNull();
    expect(report.swaps[1]?.to?.title).toBe('Next');

    const history = parseQueueHistory({
      chainId: 'chain-1',
      items: [],
      swaps: [
        {
          id: 'swap-end',
          at: '2026-10-31T18:10:00.000Z',
          reason: 'no_candidate',
          from: { downloadId: 'row-1', infoHash: 'aa', title: 'Dropped', indexer: 'nyaa' },
          to: null,
          details: { verdict: 'no_peers', peersConnected: 0, ageSeconds: 120 },
        },
      ],
    });

    expect(history.swaps[0]?.to).toBeNull();
  });

  it('picks the dominant reason and the newest swap', () => {
    const entry = (reason: string, at: string) => ({
      id: at,
      at,
      reason,
      seriesId: 1,
      seriesTitle: 'Series',
      season: 1,
      episodes: [1],
      chainId: 'chain',
      downloadId: 'row',
      from: { infoHash: null, title: 'Old', indexer: 'nyaa' },
      to: { infoHash: null, title: 'New', indexer: 'nyaa' },
    });
    const swaps = [
      entry('no_peers', '2026-10-31T18:10:00.000Z'),
      entry('no_peers', '2026-10-31T17:00:00.000Z'),
      entry('idle', '2026-10-31T16:00:00.000Z'),
    ];

    expect(dominantSwapReason(swaps)).toBe('no_peers');
    expect(newestSwap(swaps)?.id).toBe('2026-10-31T18:10:00.000Z');
    expect(newestSwap([])).toBeNull();
  });
});
