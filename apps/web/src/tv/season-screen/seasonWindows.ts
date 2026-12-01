import { currentSeasonWindow, MEDIA_SEASONS, nextSeasonWindow } from '../../api/series';
import type { MediaSeason } from '../../api/types';

/**
 * The three halves of the calendar, and the cours each one names (T63 §2).
 *
 * The rail's fourth item is **not** a section of the library: it is the cour itself. The screen asks
 * the same discovery route the desktop's Temporada tab uses and paints **every** entry the cour
 * lists, whether the tracker has it or not — that is the whole point of the entry.
 *
 * This module is the calendar half of that: the tabs, the window each tab opens on, and the four
 * past cours the second row of chips offers. It is pure — the screen's only clock is the `Date` it
 * is handed — so the model can be asserted without a render.
 */

/** How many past cours the selector offers (T63 §2 asks for at least the last four). */
export const TV_SEASON_PAST_COUNT = 4;

export type TvSeasonTab = 'current' | 'next' | 'past';

/** The three halves of the calendar, named the way a viewer reads them. */
export const TV_SEASON_TABS: Readonly<Record<TvSeasonTab, string>> = Object.freeze({
  current: 'Temporada atual',
  next: 'Próxima temporada',
  past: 'Temporadas passadas',
});

/** The tabs in ring order (object key order is an implementation detail of the map above). */
export const TV_SEASON_TAB_IDS: readonly TvSeasonTab[] = Object.freeze<TvSeasonTab[]>([
  'current',
  'next',
  'past',
]);

const SEASON_LABELS: Record<MediaSeason, string> = {
  WINTER: 'Inverno',
  SPRING: 'Primavera',
  SUMMER: 'Verão',
  FALL: 'Outono',
};

/** One cour of the calendar: what the route is asked for and what the chips name. */
export interface SeasonWindow {
  season: MediaSeason;
  year: number;
}

/** A window's identity in the per-window state map (`FALL:2026`). */
export const windowKey = (window: SeasonWindow): string => `${window.season}:${window.year}`;

/** Same cour, by value (the windows are rebuilt on every render). */
export const sameWindow = (left: SeasonWindow, right: SeasonWindow): boolean =>
  left.season === right.season && left.year === right.year;

/**
 * The window a tab asks the route for; the calendar is the only clock in the decision.
 *
 * `past` has no single answer — it opens on the most recent past cour, and the chips below the tabs
 * let the viewer walk the rest (`pastSeasonWindows`).
 */
export function seasonWindowFor(tab: TvSeasonTab, now: Date = new Date()): SeasonWindow {
  if (tab === 'current') return currentSeasonWindow(now);
  if (tab === 'next') return nextSeasonWindow(now);
  return pastSeasonWindows(now)[0] ?? currentSeasonWindow(now);
}

/**
 * The `count` cours before the current one, newest first: from FALL 2026 that is SUMMER 2026,
 * SPRING 2026, WINTER 2026 and FALL 2025. The ordinal (`year * 4 + seasonIndex`) is what makes the
 * walk cross the year boundary without special cases.
 */
export function pastSeasonWindows(
  now: Date = new Date(),
  count: number = TV_SEASON_PAST_COUNT,
): SeasonWindow[] {
  const current = currentSeasonWindow(now);
  const index = MEDIA_SEASONS.indexOf(current.season);
  const base = current.year * MEDIA_SEASONS.length + (index < 0 ? 0 : index);

  const windows: SeasonWindow[] = [];
  for (let step = 1; step <= count; step += 1) {
    const ordinal = base - step;
    const season =
      MEDIA_SEASONS[
        ((ordinal % MEDIA_SEASONS.length) + MEDIA_SEASONS.length) % MEDIA_SEASONS.length
      ];
    if (season === undefined) continue;
    windows.push({ season, year: Math.floor(ordinal / MEDIA_SEASONS.length) });
  }
  return windows;
}

/** `Verão de 2026` — the line under the title and the label of a past-cour chip. */
export function seasonWindowLabel(window: SeasonWindow): string {
  return `${SEASON_LABELS[window.season]} de ${window.year}`;
}
