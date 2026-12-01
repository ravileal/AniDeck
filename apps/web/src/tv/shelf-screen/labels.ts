/**
 * The numbers and the words one card prints: `S01E07`, `faltam 12 min`, `há 5 dias`.
 *
 * Extracted from the shelf screen (wave 2a) because none of them is state or layout: each takes a
 * value — and, where it needs one, the clock the caller passes — and answers a string. The page
 * reads `Date.now()` once and hands it in, which is what keeps the badges on the same instant the
 * tests pin.
 */

import type { TvEpisodeProgress } from '../tvSeriesApi';

/** One day, in ms — the unit «Lançando recentemente» counts its two windows in. */
export const DAY_MS = 86_400_000;

const pad2 = (value: number): string => String(value).padStart(2, '0');

/** `S01E07`. */
export const episodeCode = (season: number, number: number): string =>
  `S${pad2(season)}E${pad2(number)}`;

/** `position/duration` as the 0–100 the bar paints; a missing duration is 0, never `NaN`. */
export function watchedPercent(progress: TvEpisodeProgress): number {
  if (!Number.isFinite(progress.durationSeconds) || progress.durationSeconds <= 0) return 0;
  const ratio = progress.positionSeconds / progress.durationSeconds;
  return Math.max(0, Math.min(100, Math.round(ratio * 100)));
}

/** `faltam 12 min` — the one number a «continue watching» card is worth. */
export function remainingLabel(progress: TvEpisodeProgress): string {
  const left = Math.max(0, progress.durationSeconds - progress.positionSeconds);
  if (!Number.isFinite(left) || left <= 60) return 'faltam segundos';
  return `faltam ${String(Math.round(left / 60))} min`;
}

/** `hoje`, `ontem`, `há 5 dias`, `em 6 dias` — how far an airdate is from `now`. */
export function dayDistanceLabel(at: number, now: number): string {
  const days = Math.round((at - now) / DAY_MS);
  if (days === 0) return 'hoje';
  if (days === 1) return 'amanhã';
  if (days === -1) return 'ontem';
  return days > 0 ? `em ${String(days)} dias` : `há ${String(Math.abs(days))} dias`;
}

/** An ISO instant as ms, or `null` when the row carries no usable date. */
export function parseInstant(iso: string | null): number | null {
  if (iso === null) return null;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? at : null;
}
