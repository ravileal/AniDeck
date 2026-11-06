import { afterEach, describe, expect, it, vi } from 'vitest';
import { addAnime, deleteEpisodeFile, setEpisodeMonitored } from './series';
import type { EpisodeDTO } from './types';

/**
 * T20.1 — the two write calls the episode row owns. The client already normalises errors; these
 * tests pin the method, the path and the body the api contract names.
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
