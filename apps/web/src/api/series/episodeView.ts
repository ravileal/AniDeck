import type { EpisodeDTO, EpisodeProgressDTO } from '../types';

/**
 * The episode row as the library and the TV screens speak about it (T45, T49): the label, the
 * watched marker and the resume timing. Pure, so the two screens and the tests cannot drift on the
 * exact words.
 */

/**
 * `T1 · EP03` — the episode as the library speaks about it (T49).
 *
 * One label for the card's episode menu and for "Continuar assistindo": the season comes first
 * because one tracked item is one season, and the number is zero-padded to the width the episode
 * lists already use.
 */
export const episodeLabel = (episode: { season: number; number: number }): string =>
  `T${episode.season} · EP${String(episode.number).padStart(2, '0')}`;

/**
 * The one "assistido" answer the row uses (T45): the user's marker, or the player's own watched
 * verdict once the remaining-15% rule is met. A row with neither is unwatched.
 */
export const isEpisodeWatched = (
  episode: Pick<EpisodeDTO, 'hasFile' | 'watched' | 'progress'>,
): boolean => episode.watched === true || episode.progress?.watched === true;

/**
 * The row's resume timing (T45): how long is left, never a percentage and never a claim about a
 * file that is gone. `null` when there is nothing to resume — no file, no progress, or an episode
 * the user/player already considers watched (the watched icon says that instead).
 */
export const episodeProgressLabel = (
  episode: Pick<EpisodeDTO, 'hasFile' | 'watched' | 'progress'>,
): string | null => {
  if (!episode.hasFile) return null;
  if (isEpisodeWatched(episode)) return null;

  const progress: EpisodeProgressDTO | null | undefined = episode.progress;
  if (progress === null || progress === undefined) return null;
  if (!Number.isFinite(progress.positionSeconds) || !Number.isFinite(progress.durationSeconds)) {
    return null;
  }
  if (progress.durationSeconds <= 0) return null;

  const remaining = progress.durationSeconds - progress.positionSeconds;
  if (remaining <= 0) return null;
  const minutes = Math.max(1, Math.ceil(remaining / 60));
  return minutes === 1 ? 'Falta 1 min' : `Faltam ${minutes} min`;
};

/** How much of the season the user has watched, or `null` when nothing is watched yet (T45). */
export const seriesWatchProgress = (
  episodes: readonly Pick<EpisodeDTO, 'hasFile' | 'watched' | 'progress'>[],
): { watched: number; total: number; label: string } | null => {
  if (episodes.length === 0) return null;
  const watched = episodes.filter(isEpisodeWatched).length;
  if (watched === 0) return null;
  const total = episodes.length;
  return {
    watched,
    total,
    label: `${watched} de ${total} ${total === 1 ? 'assistido' : 'assistidos'}`,
  };
};
