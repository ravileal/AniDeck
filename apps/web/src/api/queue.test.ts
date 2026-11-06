import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  canCancel,
  canRetry,
  fetchQueueFiles,
  grabRelease,
  isTerminalQueueState,
  queueEpisodesLabel,
  queueIndexerLabel,
  queueStateLabel,
  queueStateTone,
  queueTimelineTime,
  queueTranslationLabel,
  queueTranslationTitle,
  selectQueueFiles,
  torrentFileName,
} from './queue';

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
