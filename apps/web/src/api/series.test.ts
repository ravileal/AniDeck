import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './client';
import {
  addAnime,
  addAnimeToLibrary,
  awaitEpisodeAction,
  currentSeasonWindow,
  deleteEpisodeFile,
  downloadEpisode,
  episodeAction,
  episodeFailureNotice,
  episodeLabel,
  episodeProgressLabel,
  fetchSeasonalAnime,
  fetchSeriesDetail,
  isEpisodeWatched,
  patchEpisodeMonitored,
  patchEpisodeWatched,
  removeSeries,
  seasonWindowFor,
  seriesWatchProgress,
  setEpisodeMonitored,
  setSeriesTracking,
  watchEpisode,
} from './series';
import type { EpisodeDTO, PlaybackDTO, QueueItemDTO, ReleaseDTO, SeriesDetailDTO } from './types';

/**
 * T20.1 — the two write calls the episode row owns; T26.4 adds the three calls the library's mode
 * dialog makes (the detail read, the two-flag PATCH and the delete that never touches files). The
 * client already normalises errors; these tests pin the method, the path and the body the api
 * contract names.
 */

const episode: EpisodeDTO = {
  id: 11,
  seriesId: 7,
  season: 1,
  number: 3,
  title: null,
  airDate: null,
  monitored: false,
  hasFile: false,
  watched: false,
  progress: null,
  thumbUrl: null,
  aired: true,
  file: null,
  status: 'untracked',
  download: null,
  pack: null,
  synthetic: false,
};

const stubApi = (
  handler: (url: string, init?: RequestInit) => Response,
): ReturnType<typeof vi.fn> => {
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : String(input);
    return Promise.resolve(handler(url, init));
  });
  vi.stubGlobal('fetch', mock);
  return mock;
};

const jsonResponse = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('addAnime', () => {
  it('posts {anilistId, mode} for the chosen add mode', async () => {
    const fetchMock = stubApi(() => jsonResponse(episode));

    await addAnime(5, 'future');

    const [input, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(input)).toBe('/api/v1/series');
    expect((init?.method ?? '').toUpperCase()).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ anilistId: 5, mode: 'future' }));
  });
});

describe('setEpisodeMonitored', () => {
  it('PATCHes the episode path with the boolean and answers the re-read row', async () => {
    const fetchMock = stubApi(() => jsonResponse(episode));

    const updated = await setEpisodeMonitored(7, 1, 3, false);

    expect(updated).toEqual(episode);
    const [input, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(input)).toBe('/api/v1/series/7/episodes/1/3');
    expect((init?.method ?? '').toUpperCase()).toBe('PATCH');
    expect(init?.body).toBe(JSON.stringify({ monitored: false }));
  });
});

describe('patchEpisodeMonitored and patchEpisodeWatched (T45)', () => {
  it('PATCHes {monitored} and {watched} through the same episode path', async () => {
    const fetchMock = stubApi(() => jsonResponse(episode));

    await patchEpisodeMonitored(7, 1, 3, false);
    await patchEpisodeWatched(7, 1, 3, true);

    expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
      '/api/v1/series/7/episodes/1/3',
      '/api/v1/series/7/episodes/1/3',
    ]);
    expect(fetchMock.mock.calls.map(([, init]) => init?.body)).toEqual([
      JSON.stringify({ monitored: false }),
      JSON.stringify({ watched: true }),
    ]);
  });
});

describe('episode watched/progress helpers (T45)', () => {
  const withFile: EpisodeDTO = {
    ...episode,
    hasFile: true,
    status: 'imported',
    progress: { positionSeconds: 60, durationSeconds: 600, watched: false },
  };

  it('reads the player verdict and the user marker as the same watched fact', () => {
    expect(isEpisodeWatched(withFile)).toBe(false);
    expect(isEpisodeWatched({ ...withFile, watched: true })).toBe(true);
    expect(
      isEpisodeWatched({
        ...withFile,
        progress: { positionSeconds: 580, durationSeconds: 600, watched: true },
      }),
    ).toBe(true);
  });

  it('shows the time left only while there is a file and it is not watched', () => {
    expect(episodeProgressLabel(withFile)).toBe('Faltam 9 min');
    // A stale progress row on an episode without a file is not something to resume.
    expect(episodeProgressLabel({ ...withFile, hasFile: false })).toBeNull();
    expect(episodeProgressLabel({ ...withFile, watched: true })).toBeNull();
    expect(episodeProgressLabel({ ...withFile, progress: null })).toBeNull();
  });

  it('shows no series progress until one episode is watched', () => {
    expect(seriesWatchProgress([withFile, episode])).toBeNull();
    expect(seriesWatchProgress([{ ...withFile, watched: true }, episode])).toEqual({
      watched: 1,
      total: 2,
      label: '1 de 2 assistidos',
    });
  });
});

describe('deleteEpisodeFile', () => {
  it('DELETEs the file path and resolves the empty 204', async () => {
    const fetchMock = stubApi(
      () =>
        ({
          ok: true,
          status: 204,
          headers: new Headers(),
          text: async () => '',
        }) as unknown as Response,
    );

    await expect(deleteEpisodeFile(7, 1, 3)).resolves.toBeUndefined();

    const [input, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(input)).toBe('/api/v1/series/7/episodes/1/3/file');
    expect((init?.method ?? '').toUpperCase()).toBe('DELETE');
    expect(init?.body).toBeUndefined();
  });
});

describe('fetchSeriesDetail', () => {
  it('GETs the series path and answers the rows the mode dialog reads', async () => {
    const detail = { id: 7, episodes: [episode], relations: [] };
    const fetchMock = stubApi(() => jsonResponse(detail));

    const result = await fetchSeriesDetail(7);

    expect(result).toEqual(detail);
    const [input, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(input)).toBe('/api/v1/series/7');
    expect((init?.method ?? 'GET').toUpperCase()).toBe('GET');
    expect(init?.body).toBeUndefined();
  });
});

describe('setSeriesTracking', () => {
  it('PATCHes both mode flags in one body, because one mode is a pair', async () => {
    const fetchMock = stubApi(() => jsonResponse(episode));

    await setSeriesTracking(7, { monitored: true, autoDownload: false });

    const [input, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(input)).toBe('/api/v1/series/7');
    expect((init?.method ?? '').toUpperCase()).toBe('PATCH');
    expect(init?.body).toBe(JSON.stringify({ monitored: true, autoDownload: false }));
  });
});

describe('removeSeries', () => {
  /** What an api that answers nothing at all reads as (its old `204`, and any malformed body). */
  const NOTHING_DELETED = {
    deletedFiles: 0,
    deletedPayloads: 0,
    torrentsRemoved: [],
    torrentsFailed: [],
  };

  it('DELETEs with deleteFiles=false so the tracked row goes and the files stay', async () => {
    const fetchMock = stubApi(() => jsonResponse({ deletedFiles: 0 }));

    await expect(removeSeries(7)).resolves.toEqual(NOTHING_DELETED);

    const [input, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(input)).toBe('/api/v1/series/7?deleteFiles=false');
    expect((init?.method ?? '').toUpperCase()).toBe('DELETE');
  });

  it('answers how many files the deleteFiles=true removal unlinked (T49)', async () => {
    const fetchMock = stubApi(() => jsonResponse({ deletedFiles: 3, deletedPayloads: 3 }));

    await expect(removeSeries(7, { deleteFiles: true })).resolves.toEqual({
      ...NOTHING_DELETED,
      deletedFiles: 3,
      deletedPayloads: 3,
    });

    const [input] = fetchMock.mock.calls[0] ?? [];
    expect(String(input)).toBe('/api/v1/series/7?deleteFiles=true');
  });

  it('carries the torrents the client dropped and the ones it refused (T96)', async () => {
    stubApi(() =>
      jsonResponse({
        deletedFiles: 2,
        deletedPayloads: 2,
        torrentsRemoved: ['0123456789abcdef0123456789abcdef01234567'],
        torrentsFailed: [{ infoHash: 'fedcba9876543210fedcba9876543210fedcba98', error: 'boom' }],
      }),
    );

    await expect(removeSeries(7, { deleteFiles: true })).resolves.toEqual({
      deletedFiles: 2,
      deletedPayloads: 2,
      torrentsRemoved: ['0123456789abcdef0123456789abcdef01234567'],
      torrentsFailed: [{ infoHash: 'fedcba9876543210fedcba9876543210fedcba98', error: 'boom' }],
    });
  });

  it('reads an api that still answers the old empty 204 as "nothing deleted"', async () => {
    stubApi(
      () =>
        ({
          ok: true,
          status: 204,
          headers: new Headers(),
          text: async () => '',
        }) as unknown as Response,
    );

    await expect(removeSeries(7)).resolves.toEqual(NOTHING_DELETED);
  });
});

describe('episodeLabel', () => {
  it('names the season and the zero-padded episode the whole library uses', () => {
    expect(episodeLabel({ season: 1, number: 3 })).toBe('T1 · EP03');
    expect(episodeLabel({ season: 2, number: 12 })).toBe('T2 · EP12');
  });
});

describe('episodeFailureNotice (T49)', () => {
  it('names no_release and offers a fresh search instead of a generic sentence', () => {
    const notice = episodeFailureNotice(new ApiError(404, 'no_release', 'no release'));

    expect(notice.title).toBe('Nenhum lançamento aprovado');
    expect(notice.description).toContain('Procure de novo');
    expect(notice.retry).toBe(true);
    expect(notice.title.toLowerCase()).not.toContain('não foi possível');
  });

  it('prints the api blocklist reason for release_blocked and does not offer a retry', () => {
    const notice = episodeFailureNotice(
      new ApiError(409, 'release_blocked', 'bloqueado por no_video_files'),
    );

    expect(notice.title).toBe('Release bloqueado');
    expect(notice.description).toBe('bloqueado por no_video_files');
    expect(notice.retry).toBe(false);
  });

  it('says the episode is outside the series monitoring for not_monitored', () => {
    const notice = episodeFailureNotice(new ApiError(409, 'not_monitored', 'not monitored'));

    expect(notice.title).toBe('Episódio desmarcado');
    expect(notice.description).toContain('monitoramento');
    expect(notice.retry).toBe(false);
  });

  it('separates a tracker that did not answer from the hub, the indexers and the player', () => {
    const offline = episodeFailureNotice(new ApiError(0, 'network', 'Network request failed'));
    const hub = episodeFailureNotice(new ApiError(502, 'hub_unavailable', 'hub down'));
    const indexers = episodeFailureNotice(
      new ApiError(502, 'indexers_unavailable', 'no indexer answered'),
    );
    const player = episodeFailureNotice(new ApiError(503, 'player_disabled', 'player off'));

    expect(offline.title).toBe('Sem conexão com o tracker');
    expect(offline.retry).toBe(true);
    expect(hub.title).toBe('O hub não respondeu');
    expect(hub.retry).toBe(true);
    // T53: the two 502s and the 503 are not one sentence — each names who did not answer.
    expect(indexers.title).toBe('Os indexadores não responderam');
    expect(indexers.retry).toBe(true);
    expect(player.title).toBe('O player está fora do ar');
    expect(player.retry).toBe(false);
  });

  it('names a download already in flight for the same episode, without offering a retry', () => {
    const notice = episodeFailureNotice(
      new ApiError(409, 'already_active', 'episode 3 is already downloading'),
    );

    expect(notice.title).toBe('Este episódio já está baixando');
    expect(notice.description).toContain('A fila já tem um download');
    expect(notice.retry).toBe(false);
    // The old blanket "a fila já tem este download" lived on the TV only; both surfaces now name
    // the situation, and neither ever says it could not download.
    expect(notice.title).not.toBe('a fila já tem este download');
  });

  it('falls back to the api message without ever claiming it could not download', () => {
    const notice = episodeFailureNotice(new ApiError(500, 'internal_error', 'banco fora'));

    expect(notice.title).toBe('O download não começou');
    expect(notice.description).toBe('banco fora');
  });

  /**
   * T71: the raw transport message is gone. "signal is aborted without reason" was what the DOM
   * threw when the watch call outlived the client budget, and it was both unreadable and false —
   * the api finished the add and playback worked afterwards.
   */
  it('never prints the transport abort message (T71)', () => {
    const aborted = episodeFailureNotice(
      new ApiError(0, 'aborted', 'signal is aborted without reason'),
    );
    const timedOut = episodeFailureNotice(
      new ApiError(0, 'timeout', 'Request timed out after 15000 ms'),
    );

    for (const notice of [aborted, timedOut]) {
      expect(notice.title).toBe('Sem conexão com o tracker');
      expect(notice.description).not.toContain('aborted');
      expect(notice.description).not.toContain('timed out');
      expect(notice.description).not.toContain('signal');
    }
  });
});

const release: ReleaseDTO = {
  id: 44,
  seriesId: 7,
  indexer: 'nyaa',
  title: '[SubsPlease] Yagate Kimi ni Naru - 03 (1080p)',
  guid: 'https://nyaa.test/view/44',
  infoHash: 'abc',
  size: 1_400_000_000,
  seeders: 20,
  category: 'Anime',
  parsed: {
    resolution: '1080p',
    source: 'WEB',
    codec: 'h264',
    audio: ['jpn'],
    group: 'SubsPlease',
    season: 1,
    episodes: [3],
    isSeasonPack: false,
    isBatch: false,
    version: 1,
    subs: 'ptbr',
    confidence: 0.9,
  },
  score: 90,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: [],
  publishedAt: null,
  fetchedAt: '2026-11-01T00:00:00.000Z',
};

const queueItem = {
  id: 'c0ffee00-0000-4000-8000-000000000000',
  seriesId: 7,
  releaseId: 44,
  season: 1,
  episodes: [3],
  state: 'queued',
  queuePriority: 0,
  jumpedAt: null,
} as unknown as QueueItemDTO;

describe('downloadEpisode (T49)', () => {
  it('grabs the first approved row narrowed to the clicked episode', async () => {
    const fetchMock = stubApi((url, init) => {
      if (url.startsWith('/api/v1/series/7/releases')) return jsonResponse([release]);
      if (url === '/api/v1/queue' && (init?.method ?? '').toUpperCase() === 'POST') {
        return jsonResponse(queueItem);
      }
      throw new Error(`unexpected request: ${url}`);
    });

    const outcome = await downloadEpisode(7, 1, 3);

    expect(outcome).toEqual({ ok: true, item: queueItem, release });
    const [grabUrl, grabInit] = fetchMock.mock.calls[1] ?? [];
    expect(String(grabUrl)).toBe('/api/v1/queue');
    expect(grabInit?.body).toBe(JSON.stringify({ releaseId: 44, season: 1, episodes: [3] }));
  });

  it('answers a local no_release when the indexers have no approved row', async () => {
    stubApi(() => jsonResponse([]));

    const outcome = await downloadEpisode(7, 1, 3);

    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('expected a refusal');
    expect(outcome.error.code).toBe('no_release');
  });

  it('hands the grab refusal back instead of throwing it away', async () => {
    stubApi((url, init) => {
      if (url.startsWith('/api/v1/series/7/releases')) return jsonResponse([release]);
      if (url === '/api/v1/queue' && (init?.method ?? '').toUpperCase() === 'POST') {
        return {
          ok: false,
          status: 409,
          headers: new Headers({ 'content-type': 'application/json' }),
          text: async () => JSON.stringify({ error: 'release_blocked', message: 'bloqueado' }),
        } as unknown as Response;
      }
      throw new Error(`unexpected request: ${url}`);
    });

    const outcome = await downloadEpisode(7, 1, 3);

    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('expected a refusal');
    expect(outcome.error.status).toBe(409);
    expect(outcome.error.code).toBe('release_blocked');
  });
});

describe('watchEpisode (T49)', () => {
  it('POSTs the episode watch route and answers the playback with the queue row', async () => {
    const fetchMock = stubApi(() =>
      jsonResponse({ queueItemId: queueItem.id, playback: { enabled: true, mode: 'live' } }),
    );

    const answer = await watchEpisode(7, 1, 3);

    expect(answer.queueItemId).toBe(queueItem.id);
    const [input, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(input)).toBe('/api/v1/series/7/episodes/1/3/watch');
    expect((init?.method ?? '').toUpperCase()).toBe('POST');
  });

  /**
   * T71: the submission budget expiring is not a failure. The old call blocked on the player and
   * outlived the budget, so this case threw an `ApiError(0, 'timeout')` and the screen printed
   * "Sem conexão com o tracker / signal is aborted without reason" over a download that was running.
   */
  it('reads an expired submission budget as still preparing, never as an abort', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('signal is aborted without reason', 'AbortError')),
            );
          }),
      ),
    );

    const answer = await watchEpisode(7, 1, 3, { timeoutMs: 5 });

    expect(answer).toEqual({ queueItemId: null, state: 'preparing', playback: null });
  });
});

describe('addAnimeToLibrary (T42)', () => {
  it('always names the mode in the POST body', async () => {
    const fetchMock = stubApi(() => jsonResponse({ ...episode, id: 1 }));

    await addAnimeToLibrary(101573, 'future');

    const [input, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(input)).toBe('/api/v1/series');
    expect((init?.method ?? '').toUpperCase()).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ anilistId: 101573, mode: 'future' }));
  });
});

describe('the Lançando agora window (T42)', () => {
  it('derives the calendar cour from the month', () => {
    expect(currentSeasonWindow(new Date('2026-01-15T00:00:00Z')).season).toBe('WINTER');
    expect(currentSeasonWindow(new Date('2026-04-15T00:00:00Z')).season).toBe('SPRING');
    expect(currentSeasonWindow(new Date('2026-07-15T00:00:00Z')).season).toBe('SUMMER');
    expect(currentSeasonWindow(new Date('2026-10-15T00:00:00Z')).season).toBe('FALL');
    expect(currentSeasonWindow(new Date('2026-10-15T00:00:00Z')).year).toBe(2026);
  });

  it('takes the year from the airing series and falls back to the calendar year', () => {
    const now = new Date('2026-02-15T00:00:00Z');
    const airing = [
      { airingStatus: 'RELEASING', year: 2025 },
      { airingStatus: 'RELEASING', year: 2025 },
      { airingStatus: 'FINISHED', year: 2018 },
    ] as never;

    expect(seasonWindowFor(airing, now)).toEqual({ season: 'WINTER', year: 2025 });
    expect(seasonWindowFor([{ airingStatus: 'FINISHED', year: 2018 }] as never, now)).toEqual({
      season: 'WINTER',
      year: 2026,
    });
  });

  it('reads the seasonal route with the season, the year and the column size', async () => {
    const fetchMock = stubApi(() => jsonResponse([]));

    await fetchSeasonalAnime({ season: 'SPRING', year: 2026 });

    const [input] = fetchMock.mock.calls[0] ?? [];
    expect(String(input)).toBe('/api/v1/metadata/season?season=SPRING&year=2026&limit=12');
  });
});

describe('what an episode accepts after a removal (T67)', () => {
  /** The player's answer for a file it can open right now. */
  const playable = (): PlaybackDTO =>
    ({
      enabled: true,
      mode: 'stream',
      hash: 'abc',
      file_index: 0,
      reason: null,
    }) as unknown as PlaybackDTO;

  /** A one-episode season as the screen paints it, with the file kept or gone. */
  const detailWith = (hasFile: boolean): SeriesDetailDTO =>
    ({
      id: 7,
      titleRomaji: 'Tokyo Revengers',
      episodes: [{ ...episode, hasFile, file: null }],
    }) as unknown as SeriesDetailDTO;

  it('offers download for a row without a file and play only for a file the player opens', () => {
    expect(episodeAction({ hasFile: false }, null)).toBe('download');
    expect(episodeAction({ hasFile: true }, playable())).toBe('play');
    // A file the player will not open is neither verb: the card would be a dead button.
    expect(episodeAction({ hasFile: true }, null)).toBeNull();
    expect(episodeAction({ hasFile: true }, { ...playable(), enabled: false })).toBeNull();
    expect(episodeAction({ hasFile: true }, { ...playable(), mode: 'none' })).toBeNull();
  });

  it('settles only on the read that paints an actionable episode', async () => {
    const read = vi
      .fn<() => Promise<SeriesDetailDTO | null>>()
      // The write's own answer is not the screen's: a read that has not landed yet answers nothing.
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(detailWith(false));

    await expect(awaitEpisodeAction(read, { season: 1, number: 3 })).resolves.toMatchObject({
      action: 'download',
      reason: null,
    });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('gives up with the reason when the file is still reported or no read lands', async () => {
    const keepFile = vi.fn<() => Promise<SeriesDetailDTO | null>>(async () => detailWith(true));
    await expect(awaitEpisodeAction(keepFile, { season: 1, number: 3 })).resolves.toMatchObject({
      action: null,
      reason: 'file_still_there',
    });

    const silent = vi.fn<() => Promise<SeriesDetailDTO | null>>(async () => null);
    await expect(awaitEpisodeAction(silent, { season: 1, number: 3 }, 2)).resolves.toMatchObject({
      action: null,
      reason: 'unanswered',
    });
    expect(silent).toHaveBeenCalledTimes(2);
  });

  it('treats a row that left the season as re-grabbable', async () => {
    const read = vi.fn<() => Promise<SeriesDetailDTO | null>>(async () => ({
      ...detailWith(true),
      episodes: [],
    }));

    await expect(awaitEpisodeAction(read, { season: 1, number: 3 })).resolves.toMatchObject({
      action: 'download',
    });
  });
});
