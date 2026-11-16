import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addAnime,
  addAnimeToLibrary,
  currentSeasonWindow,
  deleteEpisodeFile,
  fetchSeasonalAnime,
  fetchSeriesDetail,
  removeSeries,
  seasonWindowFor,
  setEpisodeMonitored,
  setSeriesTracking,
} from './series';
import type { EpisodeDTO } from './types';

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
  it('DELETEs with deleteFiles=false so the tracked row goes and the files stay', async () => {
    const fetchMock = stubApi(
      () =>
        ({
          ok: true,
          status: 204,
          headers: new Headers(),
          text: async () => '',
        }) as unknown as Response,
    );

    await expect(removeSeries(7)).resolves.toBeUndefined();

    const [input, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(input)).toBe('/api/v1/series/7?deleteFiles=false');
    expect((init?.method ?? '').toUpperCase()).toBe('DELETE');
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
