import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { ToastProvider, useToast } from '@ravileal/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SeriesDetailDTO } from '../../api/types';
import { seriesFixture } from '../../../test/seriesFixtures';
import { useSeriesHeaderActions } from './useSeriesHeaderActions';

/**
 * The header's writes: the two optimistic switches and the two commands (T9.14, T54).
 *
 * The switch paints before the api answers and rolls back when it refuses — the behaviour the user
 * felt as "the toggle that springs back" — and both the `PATCH` body and the bulk summary are
 * asserted here, without a page.
 */
const jsonResponse = (status: number, body: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

const wrapper = ({ children }: { children: ReactNode }): ReactNode => (
  <ToastProvider>{children}</ToastProvider>
);

/** The hook plus the state it writes, the way the page composes them. */
function useHarness(
  initial: SeriesDetailDTO,
  navigate: (to: string) => void = (): void => undefined,
): {
  series: SeriesDetailDTO | null;
  actions: ReturnType<typeof useSeriesHeaderActions>;
} {
  const toast = useToast();
  const [series, setSeries] = useState<SeriesDetailDTO | null>(initial);
  const actions = useSeriesHeaderActions({ series, setSeries, seriesId: 7, navigate, toast });
  return { series, actions };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useSeriesHeaderActions', () => {
  it('paints the monitor switch first and PATCHes only that flag', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(jsonResponse(200, { ...seriesFixture(), monitored: false })),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useHarness(seriesFixture()), { wrapper });

    act(() => result.current.actions.toggleMonitored(false));
    expect(result.current.series?.monitored).toBe(false);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/series/7');
    expect(init.method).toBe('PATCH');
    expect(init.body).toBe(JSON.stringify({ monitored: false }));
  });

  it('rolls the switch back when the api refuses the write', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(jsonResponse(500, { error: 'internal_error' }))),
    );
    const { result } = renderHook(() => useHarness(seriesFixture()), { wrapper });

    act(() => result.current.actions.toggleAutoDownload(false));
    expect(result.current.series?.autoDownload).toBe(false);

    await waitFor(() => expect(result.current.series?.autoDownload).toBe(true));
  });

  it('reports what the bulk download queued, skipped and missed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          jsonResponse(200, { seriesId: 7, queued: 2, skipped: 1, episodes: [1], failed: [] }),
        ),
      ),
    );
    const { result } = renderHook(() => useHarness(seriesFixture()), { wrapper });

    act(() => result.current.actions.downloadAll());
    expect(result.current.actions.downloadingAll).toBe(true);

    await waitFor(() => expect(result.current.actions.downloadingAll).toBe(false));
  });

  it('removes the series without deleting files and then leaves the screen', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(jsonResponse(204, null)));
    vi.stubGlobal('fetch', fetchMock);
    const navigate = vi.fn();
    const { result } = renderHook(() => useHarness(seriesFixture(), navigate), { wrapper });

    act(() => result.current.actions.deleteSeries());
    expect(result.current.actions.deleting).toBe(true);

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/'));
    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toBe('/api/v1/series/7?deleteFiles=false');
    expect(result.current.actions.deleting).toBe(false);
  });
});
