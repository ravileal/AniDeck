import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { episodeFixture, seriesFixture } from '../../../test/seriesFixtures';
import type { TvEpisode, TvSeriesDetail } from '../tvSeriesApi';
import type { SeriesRemoval } from './useSeriesRemoval';
import { useSeriesScreen } from './useSeriesScreen';

/**
 * The season as the ring paints it: rows built from the read (including the removal's three
 * flags), the left column's sentence, and the one empty state the api's answer owns.
 */

vi.mock('./useSeriesRing', () => ({
  useSeriesRing: () => ({
    ring: { focused: null },
    subfocus: {},
    stopIndex: new Map(),
    focusedChip: null,
    ringRow: -1,
    ringKey: null,
    removeStopFocused: false,
    press: vi.fn(),
    focusByPointer: vi.fn(),
    activateByPointer: vi.fn(),
    activateFromBanner: vi.fn(),
  }),
}));

vi.mock('./useSeriesActivate', () => ({ useSeriesActivate: () => vi.fn() }));

const series = (): TvSeriesDetail =>
  ({ ...seriesFixture({ season: 1, format: 'TV' }), bannerImage: null, genres: [] }) as never;
const episode = (number: number, overrides: Partial<TvEpisode> = {}): TvEpisode =>
  ({
    ...episodeFixture({ season: 1, number }),
    progress: null,
    thumbUrl: null,
    ...overrides,
  }) as TvEpisode;

const removal = (overrides: Partial<SeriesRemoval> = {}): SeriesRemoval =>
  ({
    undo: {
      notice: null,
      phase: null,
      error: null,
      isPending: vi.fn(),
      open: vi.fn(),
      close: vi.fn(),
      undo: vi.fn(),
    },
    armedDelete: null,
    removingDelete: null,
    removalKey: null,
    noticeKey: null,
    removingRef: { current: null },
    noticeKeyRef: { current: null },
    disarmDelete: vi.fn(),
    armDelete: vi.fn(),
    deleteRow: vi.fn(),
    removeSeriesNow: vi.fn(),
    removingSeries: false,
    ...overrides,
  }) as SeriesRemoval;

const setup = (
  options: {
    episodes?: TvEpisode[];
    loading?: boolean;
    answered?: boolean;
    error?: { message: string } | null;
    removal?: SeriesRemoval;
  } = {},
) => {
  const episodes = options.episodes ?? [episode(1), episode(2)];
  const hook = renderHook(() =>
    useSeriesScreen({
      seriesId: 7,
      series: series(),
      episodes,
      playbackOf: () => null,
      loading: options.loading ?? false,
      error: (options.error ?? null) as never,
      answered: options.answered ?? true,
      situation: {
        liveTracking: { monitored: true, autoDownload: true },
        toggleMonitoring: vi.fn(),
      } as never,
      actions: {
        openPlayer: vi.fn(),
        startWatch: vi.fn(),
        downloadOnly: vi.fn(),
        cancelRow: vi.fn(),
        retryRow: vi.fn(),
        activateRow: vi.fn(),
        monitorRow: vi.fn(),
        stopPolling: vi.fn(),
      },
      removal: options.removal ?? removal(),
      subfocusRef: { current: null },
      pageRef: { current: null },
      leaveToLibrary: vi.fn(),
    }),
  );
  return hook;
};

describe('useSeriesScreen', () => {
  it('builds one row per episode of the read, in the order the read carries', () => {
    const screen = setup({ episodes: [episode(2), episode(1)] });

    expect(screen.result.current.rows.map((row) => row.key)).toEqual(['1:2', '1:1']);
    expect(screen.result.current.empty).toBe(false);
  });

  it('paints the removal on the row it owns, and only on that row', () => {
    const screen = setup({
      removal: removal({ removalKey: '1:1', removingDelete: '1:1' }),
    });

    expect(screen.result.current.rows[0]?.card).toEqual({
      kind: 'removing',
      undoOpen: false,
      busy: true,
    });
    expect(screen.result.current.rows[1]?.card.kind).toBe('missing');
  });

  it('is empty only when the api answered a season with no episodes', () => {
    expect(setup({ episodes: [] }).result.current.empty).toBe(true);
    expect(setup({ episodes: [], loading: true }).result.current.empty).toBe(false);
    expect(setup({ episodes: [], answered: false }).result.current.empty).toBe(false);
    expect(setup({ episodes: [], error: { message: 'api fora' } }).result.current.empty).toBe(
      false,
    );
  });

  it('prints the untouched monitor hint while no removal stop is focused', () => {
    const screen = setup();
    expect(screen.result.current.hint).toBe('monitora os novos episódios da série');
  });

  it('paints the series title from the read', () => {
    expect(setup().result.current.paint.title).toBe('Yagate Kimi ni Naru');
  });
});
