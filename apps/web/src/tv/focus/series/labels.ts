import type { PlaybackSubtitleState } from '../../../api/types';

/**
 * The words on a player bar and on a still (T37 F5, T46 §7).
 *
 * Portuguese is the screen's language (the tracker's UI is pt-BR throughout), so every sentence a
 * viewer reads is written in the modules under `series/` rather than at the JSX edge. This one holds
 * the identity of an episode: the code that names it, the pair of spans the player bar paints, and
 * the sentence that announces the next airing.
 */

/** `S04E01`: the season is part of the code because one tracked item is one season (T9.15). */
const pad2 = (value: number): string => String(value).padStart(2, '0');

/** `T4 · EP06`: the heading a player bar and its waiting screen lead with (T46 §7). */
export function episodeHeading(season: number, number: number): string {
  return `T${season} · EP${pad2(number)}`;
}

/**
 * The player's label, split into the two halves the bar paints (T46 §7, player 0.4.0).
 *
 * The library paints the episode first and the series after it, in two spans of its own
 * (`.pl-title-ep` / `.pl-title-series`, the separator dimmed between them), so the host hands the
 * pair over instead of a sentence the library would have to take apart again. `series` is empty for
 * a row whose series name is unknown — the bar then shows the heading alone.
 */
export interface PlayerLabel {
  /** `T4 · EP06`: what the viewer is looking for while the episode starts. */
  episode: string;
  /** The series name, confirming they opened the right show. */
  series: string;
}

/** The player's label, episode first (T46 §7). */
export function playerLabel(
  season: number,
  number: number,
  seriesTitle: string | null,
): PlayerLabel {
  return { episode: episodeHeading(season, number), series: (seriesTitle ?? '').trim() };
}

/**
 * The same label as one line, `T4 · EP06 · Série`.
 *
 * Kept for the callers that need a sentence rather than the two spans (a log, a test, an
 * accessible name); the player bar itself takes `playerLabel`.
 */
export function playerTitle(season: number, number: number, seriesTitle: string | null): string {
  const label = playerLabel(season, number, seriesTitle);
  return label.series === '' ? label.episode : `${label.episode} · ${label.series}`;
}

export const episodeCode = (season: number, number: number): string =>
  `S${pad2(season)}E${pad2(number)}`;

/** Stable identity of an episode across synthetic and persisted rows, same as the desktop's. */
export const episodeKey = (episode: { season: number; number: number }): string =>
  `${episode.season}:${episode.number}`;

/**
 * The next episode, in the room's own calendar (S2, pedido 7):
 * `Próximo: EP 8 · terça, 21:30`.
 *
 * `Intl.DateTimeFormat` with `pt-BR` and no `timeZone` is the point: the remote's device is the only
 * clock in the house the viewer trusts, so the screen never converts to UTC or to the server's zone.
 * `-feira` is dropped because a 10-foot line reads `terça, 21:30` faster than `terça-feira, 21:30`.
 *
 * A date in the past prints nothing at all: `nextEpisodeAt` is the *next* airing, and a stale one
 * would be worse than a missing line.
 */
const WEEKDAY_TIME = new Intl.DateTimeFormat('pt-BR', {
  weekday: 'long',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function nextEpisodeLabel(
  detail: { nextEpisodeAt: string | null; nextEpisodeNumber: number | null },
  now: number = Date.now(),
): string | null {
  const raw = detail.nextEpisodeAt;
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  const at = Date.parse(raw);
  if (!Number.isFinite(at) || at <= now) return null;
  const when = WEEKDAY_TIME.format(new Date(at)).replace('-feira', '');
  const prefix =
    detail.nextEpisodeNumber === null
      ? 'Próximo episódio'
      : `Próximo: EP ${detail.nextEpisodeNumber}`;
  return `${prefix} · ${when}`;
}

/** The short subtitle seal a still can carry: `PT-BR`, `ao vivo`, `sem legenda`. */
export function subtitleSeal(state: PlaybackSubtitleState | null | undefined): {
  label: string;
  tone: 'success' | 'warning' | 'neutral';
} {
  switch (state) {
    case 'ptbr':
      return { label: 'PT-BR', tone: 'success' };
    case 'live':
      return { label: 'ao vivo', tone: 'warning' };
    default:
      return { label: 'sem legenda', tone: 'neutral' };
  }
}

/**
 * The seal a still shows once the episode has a library file (T46 §2).
 *
 * "ao vivo" is a fact about a *stream* — a track the player has to translate as it plays. An episode
 * already imported is not live in that sense: it is a file on disk, ready to play, and the still says
 * what it is. The same sentence replaces the live seal in both the still's footer and its accessible
 * label, so the row never claims two different states.
 *
 * Since T84 §1 this badge is never read from the api's raw `hasFile`: it belongs to the resolved
 * state, which is why `episode/row.ts` decides it (a file the player answered `file_missing` for
 * must not wear it). This constant is the label itself, and stays here so the TV vocabulary is one
 * place.
 */
export const LIBRARY_SEAL = Object.freeze({
  label: 'pronto para assistir',
  tone: 'success' as const,
});
