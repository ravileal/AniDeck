import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlaybackDTO } from '../../api/types';
import type { TvEpisode, TvSeriesDetail } from '../tvSeriesApi';
import { TvSeriesPage } from '../TvSeriesPage';
import { actionsFor } from './actions';
import { episodeDisplay } from './display';
import { episodeRow } from './row';
import { deriveEpisodeCardState } from './state';
import type { EpisodeCardEpisode, EpisodePlaybackAnswer } from './state';

/**
 * Spec 58 — playback readiness in the front (RED first).
 *
 * Two truths are separate: a file on disk (`hasFile`) and a player-verified playback
 * (`EpisodeDTO.playback.state === 'ready'` plus a playable `/playback` answer with `enabled:true`).
 * Only the second one may paint `baixado`, a success badge/seal (`pronto para assistir`) or grant
 * play. `unverified`, `player_unavailable`, a failed/502/absent `/playback` and the legacy
 * `unanswered` row are non-success: neutral/alert with retry, delete still available.
 */

const NOW = Date.parse('2026-11-21T20:00:00.000Z');
const PAST = '2026-10-02T16:53:00.000Z';
const HASH = '0123456789abcdef0123456789abcdef01234567';

const ready = (): EpisodeCardEpisode['playback'] => ({ state: 'ready', reason: null });

const episode = (overrides: Partial<EpisodeCardEpisode> = {}): EpisodeCardEpisode => ({
  id: 14,
  aired: true,
  airDate: PAST,
  monitored: true,
  hasFile: true,
  download: null,
  progress: null,
  playback: ready(),
  ...overrides,
});

const answer = (overrides: Partial<EpisodePlaybackAnswer> = {}): EpisodePlaybackAnswer => ({
  enabled: true,
  mode: 'file',
  ...overrides,
});

const derive = (overrides: Partial<Parameters<typeof deriveEpisodeCardState>[0]> = {}) =>
  deriveEpisodeCardState({
    episode: episode(),
    playback: answer(),
    now: NOW,
    ...overrides,
  });

describe('spec 58 — episode state requires ready + enabled:true', () => {
  it('unverified file with no /playback answer is neutral, not downloaded: no play, retry and delete', () => {
    const state = derive({
      episode: episode({ playback: { state: 'unverified', reason: null } }),
      playback: null,
    });
    // ANTES/negativo: um arquivo sem verdict nunca é sucesso nem oferece play.
    expect(state.kind).not.toBe('downloaded');
    expect(actionsFor(state)).not.toContain('play');
    // Retry da verificação + delete continuam disponíveis.
    expect(actionsFor(state)).toContain('retry');
    expect(actionsFor(state)).toContain('delete');
  });

  it('player_unavailable uses the DTO reason as alert with retry and delete, never play', () => {
    const state = derive({
      episode: episode({
        playback: { state: 'player_unavailable', reason: 'player_unreachable' },
      }),
      playback: null,
    });
    expect(state).toMatchObject({
      kind: 'failed',
      reason: 'player_unreachable',
      retryable: false,
      hasFile: true,
    });
    expect(actionsFor(state)).not.toContain('play');
    expect(actionsFor(state)).toContain('retry');
    expect(actionsFor(state)).toContain('delete');
    expect(actionsFor(state)).not.toContain('download');
  });

  it('ready with a missing/502 /playback answer is not success and offers no play', () => {
    const state = derive({ episode: episode(), playback: null });
    expect(state.kind).not.toBe('downloaded');
    expect(actionsFor(state)).not.toContain('play');
    expect(actionsFor(state)).toContain('retry');
    expect(actionsFor(state)).toContain('delete');
  });

  it('only ready + enabled:true is downloaded with play and delete', () => {
    const state = derive({ episode: episode(), playback: answer() });
    expect(state).toEqual({ kind: 'downloaded' });
    expect(actionsFor(state)).toContain('play');
    expect(actionsFor(state)).toContain('delete');
  });

  it('unverified cannot be upgraded to downloaded/play by a playable /playback answer alone', () => {
    const state = derive({
      episode: episode({ playback: { state: 'unverified', reason: null } }),
      playback: answer(),
    });
    expect(state.kind).not.toBe('downloaded');
    expect(actionsFor(state)).not.toContain('play');
  });

  it('an absent DTO playback field is unverified (never ready)', () => {
    const state = derive({
      episode: episode({ playback: undefined }),
      playback: answer(),
    });
    expect(state.kind).not.toBe('downloaded');
    expect(actionsFor(state)).not.toContain('play');
  });

  it('ready with enabled:false is an alert with delete, no play', () => {
    const state = derive({
      episode: episode(),
      playback: answer({ enabled: false, mode: 'none', reason: 'player_refused' }),
    });
    expect(state).toMatchObject({
      kind: 'failed',
      reason: 'player_refused',
      retryable: false,
      hasFile: true,
    });
    expect(actionsFor(state)).not.toContain('play');
    expect(actionsFor(state)).toContain('delete');
  });
});

const FULL: TvEpisode = {
  id: 194,
  seriesId: 4,
  season: 1,
  number: 1,
  title: null,
  airDate: PAST,
  monitored: true,
  hasFile: true,
  watched: false,
  aired: true,
  file: null,
  status: 'imported',
  download: null,
  pack: null,
  synthetic: false,
  progress: null,
  thumbUrl: null,
  playback: { state: 'ready', reason: null },
};

const full = (overrides: Partial<TvEpisode> = {}): TvEpisode => ({ ...FULL, ...overrides });

const playable = (overrides: Partial<PlaybackDTO> = {}): PlaybackDTO => ({
  enabled: true,
  mode: 'file',
  hash: HASH,
  file_index: 0,
  title: 'S01E01',
  hls_url: null,
  playerBaseUrl: '',
  playerToken: '',
  subtitle: { state: 'ptbr', source: 'embedded', translated: false, track: null },
  playerUrl: 'http://player.local:8482/watch',
  ...overrides,
});

const displayOf = (rowEpisode: TvEpisode, rowAnswer: PlaybackDTO | null) =>
  episodeDisplay(episodeRow(rowEpisode, rowAnswer, NOW));

describe('spec 58 — the UI never paints unverified/player_unavailable as downloaded', () => {
  it('unverified + 502 falls back to neutral: no baixado/success seal/pronto/play, delete stays', () => {
    const unverified = full({ status: 'failed', playback: { state: 'unverified', reason: null } });
    const row = episodeRow(unverified, null, NOW);
    const display = displayOf(unverified, null);
    expect(row.playable).toBe(false);
    expect(row.playerUrl).toBeNull();
    expect(row.controls).not.toContain('play');
    expect(row.controls).toContain('delete');
    expect(display.seal).toBeNull();
    expect(display.tag).not.toEqual({ text: 'baixado', tone: 'success' });
    expect(display.label).not.toContain('baixado');
    expect(display.label).not.toContain('pronto para assistir');
    expect(display.tag.text).not.toBe('pronto para assistir');
  });

  it('player_unavailable + 502 shows the alert in words, without success seal or play', () => {
    const unavailable = full({
      status: 'failed',
      playback: { state: 'player_unavailable', reason: 'player_unreachable' },
    });
    const row = episodeRow(unavailable, null, NOW);
    const display = displayOf(unavailable, null);
    expect(row.playable).toBe(false);
    expect(row.controls).not.toContain('play');
    expect(row.controls).toContain('delete');
    expect(display.seal).toBeNull();
    expect(display.tag.tone).not.toBe('success');
    expect(display.label).not.toContain('baixado');
    expect(display.label).not.toContain('pronto para assistir');
    expect(display.note ?? display.label).toMatch(/player|indispon/i);
  });

  it('ready + enabled:true is the only row with baixado, success seal, pronto and play', () => {
    const row = episodeRow(full(), playable(), NOW);
    const display = displayOf(full(), playable());
    expect(row.playable).toBe(true);
    expect(row.playerUrl).not.toBeNull();
    expect(row.controls).toEqual(expect.arrayContaining(['play', 'delete']));
    expect(row.seal).toEqual({ label: 'pronto para assistir', tone: 'success' });
    expect(display.tag).toEqual({ text: 'baixado', tone: 'success' });
    expect(display.label).toContain('pronto para assistir');
    expect(display.label).toContain('baixado');
  });

  it('ready + 502 is not painted as downloaded/play either (error is never success)', () => {
    const row = episodeRow(full(), null, NOW);
    const display = displayOf(full(), null);
    expect(row.playable).toBe(false);
    expect(row.seal).toBeNull();
    expect(display.tag.tone).not.toBe('success');
    expect(display.label).not.toContain('baixado');
    expect(display.label).not.toContain('pronto para assistir');
  });
});

/* ---------------------------------------------------------------------------
 * Screen flow: 502 fallback, retry transition (before/during/after) and cache invalidation.
 * ------------------------------------------------------------------------- */

const jsonResponse = (body: unknown, status = 200): Response => {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => text,
    json: async () => JSON.parse(text) as unknown,
  } as unknown as Response;
};

const seasonOf = (ep: TvEpisode): TvSeriesDetail => ({
  id: 4,
  anilistId: 101573,
  malId: 37786,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  season: 1,
  rootFolder: '/animes/Yagate Kimi ni Naru',
  monitored: true,
  autoDownload: true,
  airingStatus: 'FINISHED',
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  coverImage: null,
  description: null,
  bannerImage: null,
  descriptionPt: null,
  genres: [],
  studios: [],
  averageScore: null,
  createdAt: '2026-11-07T22:28:08.956Z',
  relations: [],
  episodes: [ep],
});

const renderPage = (): void => {
  render(
    <MemoryRouter initialEntries={['/series/4']}>
      <Routes>
        <Route path="/series/:id" element={<TvSeriesPage />} />
        <Route path="/play" element={<p>player</p>} />
      </Routes>
    </MemoryRouter>,
  );
};

const card = async (): Promise<HTMLElement> => {
  await waitFor(() => expect(document.querySelector('[data-card-id="1:1"]')).not.toBeNull());
  return document.querySelector<HTMLElement>('[data-card-id="1:1"]') as HTMLElement;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('spec 58 — screen: failure is not success, retry transitions to ready', () => {
  it('has_file + unverified + /playback 502 paints neutral, no play/success, delete stays', async () => {
    const unverified = full({
      status: 'failed',
      playback: { state: 'unverified', reason: null },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = String(input);
        const method = (init.method ?? 'GET').toUpperCase();
        if (method === 'GET' && /\/api\/v1\/series\/4$/.test(url)) {
          return Promise.resolve(jsonResponse(seasonOf(unverified)));
        }
        if (method === 'GET' && /\/api\/v1\/episodes\/194\/playback$/.test(url)) {
          return Promise.resolve(jsonResponse({ error: 'player_unreachable' }, 502));
        }
        return Promise.reject(new Error(`unexpected request: ${method} ${url}`));
      }),
    );
    renderPage();
    const node = await card();
    await waitFor(() =>
      expect(node.querySelector('[data-status-tag]')?.getAttribute('data-status-tag')).toBe(
        'não verificado',
      ),
    );

    // Negativos: sem play, sem selo/badge success, sem "baixado"/"pronto para assistir".
    expect(node.getAttribute('data-playable')).toBe('false');
    expect(node.querySelector('[data-status-tag]')?.getAttribute('data-tone')).not.toBe('success');
    expect(node.textContent).not.toContain('baixado');
    expect(node.textContent).not.toContain('pronto para assistir');
    expect(node.getAttribute('aria-label')).not.toContain('pronto para assistir');
    expect(node.getAttribute('aria-label')).not.toContain('baixado');
    // Positivos: estado neutro/alerta com retry/delete.
    expect(node.getAttribute('data-episode-state')).toBe('unanswered');
    expect(node.getAttribute('aria-label')).toMatch(/não verificado/i);
    expect(node.getAttribute('aria-label')).toContain('Verificar playback de S01E01');
    expect(document.querySelector<HTMLElement>('[data-delete-id="1:1"]')).not.toBeNull();
  });

  it('M-1: hasFile + no_file/file_missing renders arquivo ausente, not player indisponível', async () => {
    const gone = full({
      status: 'failed',
      playback: { state: 'no_file', reason: 'file_missing' },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = String(input);
        const method = (init.method ?? 'GET').toUpperCase();
        if (method === 'GET' && /\/api\/v1\/series\/4$/.test(url)) {
          return Promise.resolve(jsonResponse(seasonOf(gone)));
        }
        if (method === 'GET' && /\/api\/v1\/episodes\/194\/playback$/.test(url)) {
          return Promise.resolve(
            jsonResponse(playable({ enabled: false, mode: 'none', reason: 'file_missing' })),
          );
        }
        return Promise.reject(new Error(`unexpected request: ${method} ${url}`));
      }),
    );
    renderPage();
    const node = await card();
    await waitFor(() =>
      expect(node.querySelector('[data-status-tag]')?.getAttribute('data-status-tag')).toBe(
        'arquivo ausente',
      ),
    );
    expect(node.querySelector('[data-status-tag]')?.getAttribute('data-tone')).toBe('danger');
    expect(node.querySelector('[data-status-tag]')?.getAttribute('data-status-tag')).not.toBe(
      'player indisponível',
    );
    expect(node.getAttribute('data-playable')).toBe('false');
    expect(node.getAttribute('aria-label')).not.toContain('baixado');
    expect(node.getAttribute('aria-label')).not.toContain('pronto para assistir');
    expect(document.querySelector<HTMLElement>('[data-delete-id="1:1"]')).not.toBeNull();
  });

  it('an absent/unknown DTO playback state falls back to unverified — no success or play', async () => {
    const legacy = full();
    delete legacy.playback;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = String(input);
        const method = (init.method ?? 'GET').toUpperCase();
        if (method === 'GET' && /\/api\/v1\/series\/4$/.test(url)) {
          return Promise.resolve(jsonResponse(seasonOf(legacy)));
        }
        if (method === 'GET' && /\/api\/v1\/episodes\/194\/playback$/.test(url)) {
          return Promise.resolve(jsonResponse(playable()));
        }
        return Promise.reject(new Error(`unexpected request: ${method} ${url}`));
      }),
    );
    renderPage();
    const node = await card();
    await waitFor(() =>
      expect(node.querySelector('[data-status-tag]')?.getAttribute('data-status-tag')).toBe(
        'não verificado',
      ),
    );
    expect(node.getAttribute('data-playable')).toBe('false');
    expect(node.getAttribute('aria-label')).not.toContain('pronto para assistir');
    expect(node.getAttribute('aria-label')).not.toContain('baixado');
    expect(document.querySelector<HTMLElement>('[data-delete-id="1:1"]')).not.toBeNull();
  });

  it('retry: failure -> verifies (during) -> ready+enabled paints downloaded/play after verdict OK', async () => {
    let retryPlayback!: () => void;
    const heldPlayback = new Promise<Response>((resolve) => {
      retryPlayback = () => resolve(jsonResponse(playable()));
    });
    let seasonReads = 0;
    let playbackCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = String(input);
        const method = (init.method ?? 'GET').toUpperCase();
        if (method === 'GET' && /\/api\/v1\/series\/4$/.test(url)) {
          seasonReads += 1;
          return Promise.resolve(
            jsonResponse(
              seasonOf(
                seasonReads === 1
                  ? full({ status: 'failed', playback: { state: 'unverified', reason: null } })
                  : full({ status: 'imported', playback: { state: 'ready', reason: null } }),
              ),
            ),
          );
        }
        if (method === 'GET' && /\/api\/v1\/episodes\/194\/playback$/.test(url)) {
          playbackCalls += 1;
          return playbackCalls === 1
            ? Promise.resolve(jsonResponse({ error: 'player_unreachable' }, 502))
            : heldPlayback;
        }
        return Promise.reject(new Error(`unexpected request: ${method} ${url}`));
      }),
    );

    renderPage();
    const node = await card();
    await waitFor(() =>
      expect(node.querySelector('[data-status-tag]')?.getAttribute('data-status-tag')).toBe(
        'não verificado',
      ),
    );
    // ANTES: neutro, sem play/sucesso.
    expect(node.getAttribute('data-playable')).toBe('false');
    expect(node.getAttribute('aria-label')).not.toContain('pronto para assistir');

    // Retry: o clique no card (primary=retry) dispara a verificação.
    await act(async () => {
      fireEvent.click(node);
    });

    // DURANTE: indicador de progresso/verificação, ainda sem sucesso nem play.
    await waitFor(() => expect(node.getAttribute('aria-busy')).toBe('true'));
    expect(node.getAttribute('data-playable')).toBe('false');
    expect(node.getAttribute('data-episode-state')).not.toBe('downloaded');
    expect(node.querySelector('[data-status-tag]')?.getAttribute('data-status-tag')).not.toBe(
      'baixado',
    );
    expect(node.getAttribute('aria-label')).not.toContain('pronto para assistir');

    // DEPOIS: probe OK + DTO ready invalidam o cache e pintam baixado/success/play.
    await act(async () => {
      retryPlayback();
      await heldPlayback;
    });
    await waitFor(() => expect(node.getAttribute('data-episode-state')).toBe('downloaded'));
    await waitFor(() => expect(node.getAttribute('data-playable')).toBe('true'));
    expect(node.getAttribute('aria-busy')).not.toBe('true');
    expect(node.querySelector('[data-status-tag]')?.getAttribute('data-status-tag')).toBe(
      'baixado',
    );
    expect(node.querySelector('[data-status-tag]')?.getAttribute('data-tone')).toBe('success');
    expect(node.getAttribute('aria-label')).toContain('pronto para assistir');
    expect(playbackCalls).toBeGreaterThanOrEqual(2);
    expect(seasonReads).toBeGreaterThanOrEqual(2);
  });
});
