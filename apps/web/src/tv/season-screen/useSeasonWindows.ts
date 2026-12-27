import { useCallback, useEffect, useRef, useState } from 'react';
import { toApiError } from '../../api/client';
import {
  currentSeasonWindow,
  fetchSeasonalAnimePage,
  TV_SEASON_DISCOVERY_LIMIT,
} from '../../api/series';
import { emptyWindow, mergeEntries } from './seasonWindowState';
import type { SeasonWindowState } from './seasonWindowState';
import { sameWindow, windowKey } from './seasonWindows';
import type { SeasonWindow } from './seasonWindows';

/**
 * How many entries one request asks for: AniList's `perPage` ceiling, which the api clamps to.
 * Three pages for the 117-entry cour measured on 18/11/2026 — every one of them reachable here.
 */
export const TV_SEASON_LIMIT = TV_SEASON_DISCOVERY_LIMIT;

/** One cour's pages, and the two verbs that move them. */
export interface SeasonWindowsApi {
  /** Every window the viewer has opened, by `season:year`. */
  windows: Record<string, SeasonWindowState>;
  /** The cour on screen (the tabs choose its family, the past chips choose inside «passadas»). */
  selected: SeasonWindow;
  activeKey: string;
  /** The state of the cour on screen — an empty one until its first answer. */
  active: SeasonWindowState;
  selectWindow: (window: SeasonWindow) => void;
  /** Fetches one page of one window; the one place a request is made. */
  loadPage: (window: SeasonWindow, page: number) => Promise<void>;
  /** The next page of the cour on screen — the trigger the mouse, the sentinel and the ring share. */
  loadMore: () => void;
  /** Re-reads the active window from page 1, resolving once the answer (or error) is applied. */
  refresh: () => Promise<void>;
}

/**
 * The lazy list's state (T63 §1 and §2): a map of cours, each with its own pages, its own
 * end-of-list and its own error, plus the one guard every trigger goes through.
 *
 * There is **no pagination and no cut**: the route answers one page of up to `TV_SEASON_LIMIT` and
 * says whether the cour continues (`x-season-has-next`), so the screen walks pages 1..n of the real
 * cour and paints every entry the cour lists — nothing is filtered by status any more.
 *
 * Loading the next page is triggered two ways, because the screen is watched with a remote and with
 * a mouse: the sentinel after the wall is observed (`IntersectionObserver`, so scrolling to the end
 * loads more) and the ring's focus does it too. Both call `loadMore`, so a page costs exactly one
 * request; when the route says there is no next page nothing is asked again.
 */
export function useSeasonWindows(now: Date): SeasonWindowsApi {
  const [selected, setSelected] = useState<SeasonWindow>(() => currentSeasonWindow(now));
  const [windows, setWindows] = useState<Record<string, SeasonWindowState>>({});

  const activeKey = windowKey(selected);
  const active = windows[activeKey] ?? emptyWindow();

  /** Requests in flight, by `window#page`: the one guard both triggers share (T63 §1). */
  const inFlight = useRef(new Map<string, Promise<void>>());
  const revisions = useRef(new Map<string, number>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const loadPage = useCallback((window: SeasonWindow, page: number): Promise<void> => {
    const key = windowKey(window);
    const revision = revisions.current.get(key) ?? 0;
    const token = `${key}#${String(revision)}#${String(page)}`;
    const existing = inFlight.current.get(token);
    if (existing !== undefined) return existing;

    setWindows((current) => ({
      ...current,
      [key]: { ...(current[key] ?? emptyWindow()), loading: true, error: null },
    }));

    const request = fetchSeasonalAnimePage(window, { page, limit: TV_SEASON_LIMIT }).then(
      ({ entries, hasNext }) => {
        inFlight.current.delete(token);
        if ((revisions.current.get(key) ?? 0) !== revision) return;
        if (!mounted.current) return;
        setWindows((current) => {
          const previous = current[key] ?? emptyWindow();
          return {
            ...current,
            [key]: {
              entries: page <= 1 ? [...entries] : mergeEntries(previous.entries, entries),
              page,
              hasNext,
              loading: false,
              error: null,
            },
          };
        });
      },
      (reason: unknown) => {
        inFlight.current.delete(token);
        if ((revisions.current.get(key) ?? 0) !== revision) return;
        if (!mounted.current) return;
        setWindows((current) => ({
          ...current,
          [key]: {
            ...(current[key] ?? emptyWindow()),
            loading: false,
            error: toApiError(reason).message,
          },
        }));
      },
    );
    inFlight.current.set(token, request);
    return request;
  }, []);

  const activeRef = useRef(active);
  activeRef.current = active;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  const loadMore = useCallback((): void => {
    const state = activeRef.current;
    if (state.loading || !state.hasNext || state.error !== null || state.page === 0) return;
    loadPage(selectedRef.current, state.page + 1);
  }, [loadPage]);

  const selectWindow = useCallback((window: SeasonWindow): void => {
    setSelected((current) => (sameWindow(current, window) ? current : window));
  }, []);

  const refresh = useCallback((): Promise<void> => {
    const window = selectedRef.current;
    const key = windowKey(window);
    revisions.current.set(key, (revisions.current.get(key) ?? 0) + 1);
    return loadPage(window, 1);
  }, [loadPage]);

  /** First page of a window that was never opened (or whose last attempt failed before page 1). */
  useEffect(() => {
    const state = windows[activeKey];
    if (state !== undefined && (state.page > 0 || state.loading || state.error !== null)) return;
    loadPage(selected, 1);
  }, [activeKey, loadPage, selected, windows]);

  return { windows, selected, activeKey, active, selectWindow, loadPage, loadMore, refresh };
}
