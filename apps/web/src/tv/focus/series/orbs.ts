import type { TvEpisodeProgress } from '../../tvSeriesApi';

/**
 * The circle a still wears instead of a line of text (S2, pedidos 5–7).
 *
 * One row's verdict — `Em breve`, `assistido`, `<1 de 24 min assistidos`, `não iniciado` — is a small
 * piece of arithmetic around three inputs (the air date, the api's progress row and the device
 * clock), so it lives here and the screen only paints it. The verdict `watched` is always the api's:
 * the front never re-does the `WATCHED_REMAINING_RATIO` arithmetic, because two implementations of
 * the same threshold is exactly how a TV and a desktop end up disagreeing about whether someone
 * finished an episode.
 */

/** How much of the episode is behind the viewer, 0–100, or `null` when there is nothing to draw. */
export function progressPercent(progress: TvEpisodeProgress | null): number | null {
  if (progress === null) return null;
  const { positionSeconds, durationSeconds } = progress;
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return null;
  const ratio = positionSeconds / durationSeconds;
  return Math.min(100, Math.max(0, Math.round(ratio * 100)));
}

/**
 * What the still says about progress: `assistido`, `faltam 12 min`, or nothing.
 *
 * The verdict is the api's (`watched`, computed at `WATCHED_REMAINING_RATIO`) — the screen never
 * does the 15% arithmetic itself, because two implementations of the same threshold is exactly how
 * a TV and a desktop end up disagreeing about whether someone finished an episode.
 */
export function progressLabel(progress: TvEpisodeProgress | null): string | null {
  if (progress === null) return null;
  if (progress.watched) return 'assistido';
  if (!Number.isFinite(progress.durationSeconds) || progress.durationSeconds <= 0) return null;
  const remaining = progress.durationSeconds - progress.positionSeconds;
  if (!Number.isFinite(remaining) || remaining <= 30) return 'faltam segundos';
  const minutes = Math.ceil(remaining / 60);
  return `faltam ${minutes} min`;
}

/**
 * Whether an episode's `airDate` is still ahead of the device clock (S2, pedido 4).
 *
 * `airDate` and not the api's `aired` flag, on purpose: the flag is computed when the row is
 * written, and a screen left open across the airing hour would keep calling an episode "Em breve"
 * for as long as nobody reloaded. An unparseable (or absent) date is *not* upcoming — a row the api
 * could not date is a row this screen has no business calling future.
 */
export function isUpcoming(airDate: string | null, now: number = Date.now()): boolean {
  if (airDate === null) return false;
  const at = Date.parse(airDate);
  return Number.isFinite(at) && at > now;
}

/** The four circles a row can wear (S2, pedido 5). */
export type EpisodeOrbVariant = 'watched' | 'progress' | 'pending' | 'soon';

/**
 * One row's circle: what replaces the old `assistido` / `faltam 12 min` / `não iniciado` text.
 *
 * `percent` is what the `conic-gradient` ring fills with — 100 for a watched episode, the watched
 * share for a started one, 0 for anything the viewer has not touched. `minutes` is the number the
 * face prints: minutes watched when the episode is in progress, total minutes when it was never
 * started and the api knows the duration. `partial` marks a landed-but-under-a-minute position
 * (2.6 s of a 24 min episode is `0` whole minutes, and a `0` on screen reads as a bug), so the face
 * prints `<1`.
 *
 * `label` is the whole sentence the screen deliberately keeps *off* the still — `title`/`aria-label`
 * carry it, which is the price of a circle a viewer can read at three metres.
 */
export interface EpisodeOrb {
  variant: EpisodeOrbVariant;
  /** 0–100, the ring's fill. */
  percent: number;
  /** The whole minutes the face prints, or `null` when the face carries a glyph instead. */
  minutes: number | null;
  /** `true` when `minutes` is `0` but the viewer has watched something (printed as `<1`). */
  partial: boolean;
  label: string;
}

/** The actions a still offers, in one line, with the bullet as separator (S2, pedido 6). */
export const EPISODE_ACTION_LEGEND = 'Baixar • Assistir enquanto baixa';

/**
 * The circle for one row.
 *
 * The three situations are answered in the order the spec asks for them: an episode that has not
 * aired is `Em breve` whatever the api says about progress (a date beats a stale row); a watched
 * episode is a full ring; and everything else is read from the progress the api returned, with a
 * row parked at zero treated as `não iniciado` rather than as a started episode.
 */
export function episodeOrb(input: {
  airDate: string | null;
  progress: TvEpisodeProgress | null;
  now?: number;
}): EpisodeOrb {
  const now = input.now ?? Date.now();
  if (isUpcoming(input.airDate, now)) return soonOrb();

  const progress = input.progress;
  if (progress !== null && progress.watched) return watchedOrb();

  const total = totalMinutes(progress);
  const percent = progressPercent(progress);
  if (progress !== null && percent !== null) return startedOrb(progress, percent, total);
  return pendingOrb(total);
}

/** `Em breve`: the episode has a date, and the date is still ahead. */
function soonOrb(): EpisodeOrb {
  return { variant: 'soon', percent: 0, minutes: null, partial: false, label: 'Em breve' };
}

/** A finished episode: the ring is full and the face carries the check. */
function watchedOrb(): EpisodeOrb {
  return { variant: 'watched', percent: 100, minutes: null, partial: false, label: 'assistido' };
}

/** The episode's length in whole minutes, at least one, or `null` when the api has no duration. */
function totalMinutes(progress: TvEpisodeProgress | null): number | null {
  const duration = progress === null ? 0 : progress.durationSeconds;
  return Number.isFinite(duration) && duration > 0 ? Math.max(1, Math.round(duration / 60)) : null;
}

/** The circle of an episode the viewer has started and not finished. */
function startedOrb(
  progress: TvEpisodeProgress,
  percent: number,
  total: number | null,
): EpisodeOrb {
  const position = Math.max(0, progress.positionSeconds);
  const minutes = Math.floor(position / 60);
  const partial = minutes === 0 && position > 0;
  // A progress row parked at zero is the api's "nothing played yet", not a started episode.
  if (percent === 0 && minutes === 0 && !partial) return pendingOrb(total);
  const watched = partial ? '<1' : String(minutes);
  return {
    variant: 'progress',
    percent,
    minutes,
    partial,
    label: total === null ? `${watched} min assistidos` : `${watched} de ${total} min assistidos`,
  };
}

/** `não iniciado`, with the season's episode length when the api knows it. */
function pendingOrb(total: number | null): EpisodeOrb {
  return {
    variant: 'pending',
    percent: 0,
    minutes: total,
    partial: false,
    label: total === null ? 'não iniciado' : `não iniciado · ${total} min`,
  };
}
