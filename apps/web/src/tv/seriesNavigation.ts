/**
 * Everything the TV series screen *decides*, as pure functions (T37 F5, S4) — the import surface.
 *
 * The screen itself is one render of two columns; what makes it right or wrong is the arithmetic
 * around it — which episode the list opens on, what a still says, which URL the player is opened
 * with, when a queued download became playable. None of that needs React, so it lives in
 * `./focus/series/`, split by the question each module answers:
 *
 * - `series/labels` — the identity of an episode and the words on the player bar and a still
 *   (`episodeCode`, `playerLabel`, `nextEpisodeLabel`, the two seals);
 * - `series/orbs` — the progress circle (`episodeOrb`, `progressPercent`, `progressLabel`);
 * - `series/subfocus` — the rule that keeps the sub-focus on a control that is really painted
 *   (`subfocusVerbs`, `followSubfocus`) — see its header before touching the corners;
 * - `series/episode` — which episode opens, whether it is playable, and the two URLs around it;
 * - `series/situation` — the three chips, as the desktop's `monitored`/`autoDownload` pair;
 * - `series/meta` — the facts line, the chips, the score and the synopsis;
 * - `series/centring` — how far the season list scrolls so the focused episode sits centred;
 * - `series/watch` — «assistir enquanto baixa»: the verdict, its reasons and the start notice.
 *
 * Portuguese is the screen's language (the tracker's UI is pt-BR throughout), so every sentence a
 * viewer reads is written in those modules rather than at the JSX edge. This file only re-exports
 * them: a screen keeps importing `followSubfocus`, `EpisodeVerb` or `episodeOrb` from here, and the
 * split is invisible to it.
 */

export {
  episodeCode,
  episodeHeading,
  episodeKey,
  LIBRARY_SEAL,
  nextEpisodeLabel,
  playerLabel,
  playerTitle,
  subtitleSeal,
} from './focus/series/labels';
export type { PlayerLabel } from './focus/series/labels';
export {
  EPISODE_ACTION_LEGEND,
  episodeOrb,
  isUpcoming,
  progressLabel,
  progressPercent,
} from './focus/series/orbs';
export type { EpisodeOrb, EpisodeOrbVariant } from './focus/series/orbs';
export { followSubfocus, subfocusVerbs, verbSlot } from './focus/series/subfocus';
export type { EpisodeSlot, EpisodeVerb } from './focus/series/subfocus';
export {
  initialEpisodeIndex,
  isPlayablePlayback,
  playerUrlWith,
  progressReportUrl,
} from './focus/series/episode';
export { SERIES_SITUATIONS, situationFlags, situationOf } from './focus/series/situation';
export type { SeriesSituation, SituationChip } from './focus/series/situation';
export {
  airingLabel,
  formatLabel,
  genreChips,
  mainStudio,
  MAX_GENRE_CHIPS,
  scoreBadge,
  seriesMetaLine,
  seriesSynopsis,
} from './focus/series/meta';
export {
  FOCUS_SCROLL_MARGIN,
  focusScrollDelta,
  TV_SERIES_LIST_SELECTOR,
} from './focus/series/centring';
export type { Band } from './focus/series/centring';
export {
  WATCH_FALLBACK_POLL_MS,
  WATCH_POLL_TIMEOUT_MS,
  WATCH_STALL_MESSAGE,
  WATCH_TIMEOUT_MESSAGE,
  watchFailureReason,
  watchPollVerdict,
  watchStartNotice,
} from './focus/series/watch';
export type { WatchVerdict } from './focus/series/watch';
