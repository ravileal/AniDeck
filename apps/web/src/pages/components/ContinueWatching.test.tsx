import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContinueWatching, continueEntryFor, playedPercent } from './ContinueWatching';
import type { EpisodeDTO, SeriesDTO, SeriesDetailDTO } from '../../api/types';

/**
 * T49 acceptance for "Continuar assistindo": the entry is the server's persisted progress (never
 * `localStorage`), it names the episode as `T{season} · EP{number}`, an episode whose file is gone
 * never appears, and the click opens the player of **that** episode.
 */

const series: SeriesDTO = {
  id: 7,
  anilistId: 104103,
  malId: 114417,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: 'やがて君になる',
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  season: 1,
  rootFolder: '/animes',
  monitored: true,
  autoDownload: true,
  airingStatus: null,
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  coverImage: null,
  bannerImage: null,
  genres: [],
  description: null,
  descriptionPt: null,
  studios: [],
  averageScore: null,
  createdAt: '2026-10-30T03:00:00.000Z',
};

const episode = (
  number: number,
  {
    hasFile = true,
    position = 300,
    duration = 1000,
    watched = false,
    season = 1,
  }: {
    hasFile?: boolean;
    position?: number;
    duration?: number;
    watched?: boolean;
    season?: number;
  } = {},
): EpisodeDTO => ({
  id: number,
  seriesId: 7,
  season,
  number,
  title: null,
  airDate: null,
  monitored: true,
  hasFile,
  watched: false,
  thumbUrl: null,
  aired: true,
  file: null,
  status: hasFile ? 'imported' : 'ready',
  download: null,
  pack: null,
  synthetic: false,
  progress: { positionSeconds: position, durationSeconds: duration, watched },
});

const detail = (episodes: EpisodeDTO[]): SeriesDetailDTO => ({
  ...series,
  episodes,
  relations: [],
});

const jsonResponse = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

const playback = {
  enabled: true,
  mode: 'file',
  hash: null,
  file_index: null,
  title: 'Yagate Kimi ni Naru - 03',
  hls_url: null,
  playerUrl: null,
  playerBaseUrl: '',
  playerToken: '',
  subtitle: { state: 'ptbr', source: 'embedded' as const, translated: false, track: null },
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('continueEntryFor', () => {
  it('picks the last episode with progress, not watched, still in the library', () => {
    const entry = continueEntryFor(
      series,
      detail([
        episode(1, { position: 900, watched: true }),
        episode(3, { position: 420 }),
        episode(4, { position: 800, watched: true }),
        episode(5, { hasFile: false, position: 200 }),
      ]),
    );

    expect(entry?.episode.number).toBe(3);
    expect(entry?.progress.positionSeconds).toBe(420);
  });

  it('answers null when there is nothing to resume', () => {
    expect(continueEntryFor(series, detail([episode(1, { watched: true })]))).toBeNull();
    expect(continueEntryFor(series, detail([episode(1, { hasFile: false })]))).toBeNull();
    // Another season is another tracked item (T9.15); it is never this series' resume point.
    expect(continueEntryFor(series, detail([episode(1, { season: 2 })]))).toBeNull();
  });

  it('derives the played percentage from the server numbers, clamped', () => {
    expect(playedPercent({ positionSeconds: 420, durationSeconds: 1000 })).toBe(42);
    expect(playedPercent({ positionSeconds: 0, durationSeconds: 1000 })).toBe(0);
    expect(playedPercent({ positionSeconds: 2000, durationSeconds: 1000 })).toBe(100);
    expect(playedPercent({ positionSeconds: 10, durationSeconds: 0 })).toBe(0);
  });
});

describe('ContinueWatching', () => {
  it('reads each series, shows EP + progress and opens that episode in the player', async () => {
    const calls: string[] = [];
    const mock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url === '/api/v1/series/7') return Promise.resolve(jsonResponse(detail([episode(3)])));
      if (url === '/api/v1/series/9') {
        return Promise.resolve(jsonResponse({ ...detail([episode(1, { position: 100 })]), id: 9 }));
      }
      if (url === '/api/v1/episodes/3/playback') return Promise.resolve(jsonResponse(playback));
      return Promise.reject(new Error(`unexpected request: ${url}`));
    });
    vi.stubGlobal('fetch', mock);

    render(
      <ContinueWatching series={[series, { ...series, id: 9, titleRomaji: 'Outra Série' }]} />,
    );

    const section = await screen.findByRole('region', { name: 'Continuar assistindo' });
    expect(within(section).getByText('T1 · EP03')).toBeTruthy();
    expect(within(section).getByText('30% assistido')).toBeTruthy();

    fireEvent.click(
      within(section).getByRole('button', {
        name: 'Continuar assistindo Yagate Kimi ni Naru T1 · EP03',
      }),
    );

    expect(await screen.findByText('Yagate Kimi ni Naru - 03')).toBeTruthy();
    expect(calls).toContain('/api/v1/episodes/3/playback');
  });

  it('paints nothing when no series has a resumable episode', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/v1/series/7') {
          return Promise.resolve(jsonResponse(detail([episode(1, { watched: true })])));
        }
        return Promise.reject(new Error(`unexpected request: ${url}`));
      }),
    );

    render(<ContinueWatching series={[series]} />);

    await waitFor(() => expect(document.querySelector('ul')).toBeNull());
    expect(screen.queryByRole('region', { name: 'Continuar assistindo' })).toBeNull();
  });

  it('keeps the other series when one of the episode reads fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/v1/series/7') return Promise.resolve(jsonResponse(detail([episode(3)])));
        return Promise.reject(new Error('boom'));
      }),
    );

    render(
      <ContinueWatching series={[series, { ...series, id: 9, titleRomaji: 'Outra Série' }]} />,
    );

    const section = await screen.findByRole('region', { name: 'Continuar assistindo' });
    expect(within(section).getByText('Yagate Kimi ni Naru')).toBeTruthy();
    expect(within(section).queryByText('Outra Série')).toBeNull();
  });
});
