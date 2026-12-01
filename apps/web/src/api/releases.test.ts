import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  approvedOptions,
  codecLabel,
  fetchEpisodeOptions,
  seedersLabel,
  sourceLabel,
  subsLabel,
} from './releases';
import type { ParsedReleaseDTO, ReleaseDTO } from './types';

/**
 * T19.2 acceptance for the options read: the screen only ever sees approved rows in the API order,
 * the stored read is enough when it has one, and a miss falls back to exactly one indexer search.
 */

const parsed: ParsedReleaseDTO = {
  resolution: '1080p',
  source: 'WEB',
  codec: 'h264',
  audio: ['jpn'],
  group: 'SubsPlease',
  season: 1,
  episodes: [2],
  isSeasonPack: false,
  isBatch: false,
  version: 1,
  subs: 'ptbr',
  confidence: 0.94,
};

const release = (overrides: Partial<ReleaseDTO> = {}): ReleaseDTO => ({
  id: 42,
  seriesId: 7,
  indexer: 'nyaa',
  title: 'Yagate Kimi ni Naru - 02 [1080p][PT-BR]',
  guid: 'https://nyaa.si/view/1998395',
  infoHash: 'abc123',
  size: 1_500_000_000,
  seeders: 18,
  category: '1_2',
  parsed,
  score: 87,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: ['ptbr_signal'],
  publishedAt: '2025-07-26T20:18:52.000Z',
  fetchedAt: '2026-10-30T03:00:00.000Z',
  ...overrides,
});

const jsonResponse = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

const stubApi = (
  handler: (url: string) => Response | Promise<Response>,
): ReturnType<typeof vi.fn> => {
  const mock = vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : String(input);
    return Promise.resolve(handler(url));
  });
  vi.stubGlobal('fetch', mock);
  return mock;
};

const urls = (fetchMock: ReturnType<typeof vi.fn>): string[] =>
  fetchMock.mock.calls.map(([input]) => String(input));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('approvedOptions', () => {
  it('keeps the API order and drops unsure and rejected rows', () => {
    const best = release({ id: 1, score: 90 });
    const unsure = release({ id: 2, score: 80, verdict: 'unsure' });
    const second = release({ id: 3, score: 70 });
    const rejected = release({ id: 4, score: -10, verdict: 'rejected' });

    expect(approvedOptions([best, unsure, second, rejected]).map((row) => row.id)).toEqual([1, 3]);
  });
});

describe('fetchEpisodeOptions', () => {
  it('answers the stored approved rows with exactly one read', async () => {
    const fetchMock = stubApi(() =>
      jsonResponse([
        release({ id: 11, score: 90 }),
        release({ id: 12, verdict: 'rejected', score: -1 }),
      ]),
    );

    const result = await fetchEpisodeOptions(7, { season: 1, episode: 2 });

    expect(result.searched).toBe(false);
    expect(result.releases.map((row) => row.id)).toEqual([11]);
    expect(urls(fetchMock)).toEqual(['/api/v1/series/7/releases?season=1&episode=2']);
  });

  it('searches the indexers once when the stored read has no approved row', async () => {
    const fetchMock = stubApi((url) => {
      if (new URL(url, 'http://localhost').searchParams.get('refresh') === 'true') {
        return jsonResponse([release({ id: 99 }), release({ id: 98, verdict: 'unsure' })]);
      }
      return jsonResponse([release({ id: 50, verdict: 'rejected' })]);
    });

    const result = await fetchEpisodeOptions(7, { season: 1, episode: 2 });

    expect(result.searched).toBe(true);
    expect(result.releases.map((row) => row.id)).toEqual([99]);

    const calls = urls(fetchMock);
    expect(calls).toEqual([
      '/api/v1/series/7/releases?season=1&episode=2',
      '/api/v1/series/7/releases?season=1&episode=2&refresh=true',
    ]);
    expect(calls.filter((url) => url.includes('refresh=true'))).toHaveLength(1);
  });
});

/**
 * T23.1 — the options row states the seeder count the API sent. `null` means "this indexer's feed
 * carries no count" (TokyoTosho), so it renders as a dash; printing it verbatim would show `null
 * seeders`, and turning it into `0 seeders` would claim a dead torrent the API never served.
 */
describe('seedersLabel', () => {
  it('prints the count the indexer reported', () => {
    expect(seedersLabel(release({ seeders: 18 }))).toBe('18 seeders');
  });

  it('renders an unknown count as a dash instead of null or a fake zero', () => {
    expect(seedersLabel(release({ seeders: null }))).toBe('— seeders');
    expect(seedersLabel(release({ seeders: 0 }))).toBe('0 seeders');
  });
});

/**
 * The api forwards parser tokens unchanged, so the day an indexer teaches the parser `x265` or a new
 * subtitle verdict, the chip must still say something. An exhaustive `switch` with no default renders
 * `''` for a token it has never seen — an invisible chip the user cannot even report.
 */
describe('token labels fall back instead of rendering nothing', () => {
  it('keeps the known subtitle tokens', () => {
    expect(subsLabel('ptbr')).toBe('PT-BR');
    expect(subsLabel('multi')).toBe('Multi');
    expect(subsLabel('eng')).toBe('Inglês');
    expect(subsLabel('raw')).toBe('Raw');
    expect(subsLabel('unknown')).toBe('Desconhecido');
  });

  it('keeps the known codec tokens and the empty case', () => {
    expect(codecLabel('h264')).toBe('H.264');
    expect(codecLabel('h265')).toBe('H.265');
    expect(codecLabel('av1')).toBe('AV1');
    expect(codecLabel(null)).toBe('—');
  });

  it('keeps the known source tokens and the empty case', () => {
    expect(sourceLabel('BD')).toBe('Blu-ray');
    expect(sourceLabel('WEB')).toBe('WEB');
    expect(sourceLabel('TV')).toBe('TV');
    expect(sourceLabel('DVD')).toBe('DVD');
    expect(sourceLabel(null)).toBe('—');
  });

  it('humanises a codec the web does not know yet', () => {
    expect(codecLabel('x265')).toBe('X265');
  });

  it('humanises a source the web does not know yet', () => {
    expect(sourceLabel('web-dl')).toBe('WEB-DL');
  });

  it('humanises a subs value the web does not know yet', () => {
    expect(subsLabel('spa')).toBe('SPA');
  });

  it('turns a separator into a space instead of leaking snake_case', () => {
    expect(subsLabel('pt_br')).toBe('PT BR');
  });
});
