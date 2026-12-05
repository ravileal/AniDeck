/**
 * The episode row's two behaviour cells — `Status` and `Ação` (540 lines, cyclomatic 35) — now live
 * under `pages/queue-screen/`:
 *
 * - `episodeStatus.ts` — the labels, tones and the player-failure sentence, all pure;
 * - `EpisodeStatusCell.tsx` — the badge plus the resume line;
 * - `episodeActions.ts` — the one state union the `Ação` cell renders and `EPISODE_PRIMARY`, the
 *   table that says which verb each state owns;
 * - `EpisodeActionsCell.tsx` — the renderers for those verbs, the watched/monitor icons and the
 *   two-press trash.
 *
 * This module stays the row's public name so the episode columns and the row's actions keep the
 * import they always had; nothing here decides anything.
 */

export {
  EPISODE_STATUS_LABELS,
  episodeStatusLabel,
  episodeStatusTone,
  isFutureEpisode,
  playerFailureReason,
} from '../queue-screen/episodeStatus';
export { EpisodeStatusCell } from '../queue-screen/EpisodeStatusCell';
export type { EpisodeStatusCellProps } from '../queue-screen/EpisodeStatusCell';
export { EpisodeActionsCell } from '../queue-screen/EpisodeActionsCell';
export { EpisodeLeadControl } from '../queue-screen/EpisodeLeadControl';
export type { EpisodeLeadControlProps } from '../queue-screen/EpisodeLeadControl';
export type { EpisodeActionsCellProps } from '../queue-screen/EpisodeActionsCell';
export {
  deriveEpisodeActionsState,
  EPISODE_CELL_KINDS,
  EPISODE_PRIMARY,
  EPISODE_PRIMARY_VERBS,
} from '../queue-screen/episodeActions';
export type {
  EpisodeActionsState,
  EpisodeCellKind,
  EpisodePrimaryVerb,
} from '../queue-screen/episodeActions';
