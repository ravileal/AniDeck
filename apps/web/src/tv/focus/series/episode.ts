import type { PlaybackDTO } from '../../../api/types';
import { playbackTarget } from '../../../player/playbackTarget';
import type { TvEpisodeProgress } from '../../tvSeriesApi';

/**
 * Opening an episode: which one the list lands on, whether the api's answer can be played, and the
 * two URLs around it.
 *
 * These are the decisions the screen makes around a press of OK. They are pure because each of them
 * is a rule with a wrong answer that only shows up on the television: a season that opens on the
 * first episode instead of the one the viewer stopped in, a card that says "assistir" and then opens
 * the player's error screen, a deep link that drops the deploy's own encoding.
 */

/**
 * Which episode the list opens on (spec pedido 3), over the list *in display order*.
 *
 * Three situations, in this order:
 *
 * 1. **A started episode** — the last one with progress the api does not call watched. This is the
 *    "continuar" case and the common one: the viewer stopped in the middle, and the next press of
 *    OK should resume exactly there.
 * 2. **Everything watched** — the first episode after the last watched one. A finished season opens
 *    on the episode that is actually next (a mid-season gap in the library is skipped).
 * 3. **Nothing watched** — the first episode.
 *
 * The answer is always a valid index into a non-empty list; an empty list answers `0` and the
 * screen renders its empty state instead of a ring.
 */
export function initialEpisodeIndex(
  episodes: readonly { progress: TvEpisodeProgress | null }[],
): number {
  if (episodes.length === 0) return 0;

  let lastStarted = -1;
  let lastWatched = -1;
  let hasProgress = false;
  for (let index = 0; index < episodes.length; index += 1) {
    const progress = episodes[index]?.progress ?? null;
    if (progress === null) continue;
    hasProgress = true;
    if (progress.watched) lastWatched = index;
    else lastStarted = index;
  }

  if (lastStarted >= 0) return lastStarted;
  if (!hasProgress) return 0;
  // Everything with progress is watched: the next episode is the first one after the last of them
  // that is still unwatched, or the last episode when the season ended there.
  for (let index = lastWatched + 1; index < episodes.length; index += 1) {
    if ((episodes[index]?.progress ?? null)?.watched !== true) return index;
  }
  return Math.min(lastWatched + 1, episodes.length - 1);
}

/**
 * Whether the api's answer is something the player can open right now.
 *
 * `enabled` is the feature flag, `mode` the api's verdict on this episode (`none` is "nothing to
 * stream"), and a mountable target proving the player has something to open. All three, because a
 * card that says "assistir" and then opens the player's error screen is worse than one that says why.
 */
export function isPlayablePlayback(playback: PlaybackDTO | null): boolean {
  if (playback === null) return false;
  if (playback.enabled !== true || playback.mode === 'none') return false;
  // Since T38 the player is mounted from a `{baseUrl, token, target}` triple, not from a URL: the
  // answer is playable when a target can be built, which is the same rule the mount itself applies.
  return playbackTarget(playback) !== null;
}

/**
 * The player URL, plus the deep-link param the contract asked for (F5 §Tocar).
 *
 * **No longer used by the screens** (T38): the player is mounted in-app from `{baseUrl, token,
 * target}` and reports progress through its own callback, so nothing navigates with `&report=` any
 * more. Kept because the deep link is still the contract for a player opened as a page (another
 * consumer, a manual check), and removing it would make an old bookmark lie.
 *
 * - `report` — the absolute progress URL; the player POSTs to it every 15 s and on pause/ended, so
 *   the tracker learns where the viewer stopped without an iframe listening on its behalf.
 *
 * There is no `translate` flag: from 0.3.12 the player derives the subtitle from the file, so a
 * deep link that still carries `&translate=1` is a legacy bookmark the player itself ignores.
 *
 * The base already carries `?token=…&hash=…&index=…&autoplay=1` (built by `playerSrc`), so the
 * params are appended instead of re-serialised: the deploy's own encoding survives untouched.
 */
export function playerUrlWith(playerUrl: string, additions: { reportUrl?: string | null }): string {
  const params: string[] = [];
  const report = additions.reportUrl ?? null;
  if (report !== null && report !== '') params.push(`report=${encodeURIComponent(report)}`);
  if (params.length === 0) return playerUrl;

  const hashAt = playerUrl.indexOf('#');
  const head = hashAt === -1 ? playerUrl : playerUrl.slice(0, hashAt);
  const fragment = hashAt === -1 ? '' : playerUrl.slice(hashAt);
  const separator = head.includes('?') ? '&' : '?';
  return `${head}${separator}${params.join('&')}${fragment}`;
}

/** `http://host/api/v1/episodes/14/progress` — where this episode's progress is written. */
export function progressReportUrl(origin: string, episodeId: number | null): string | null {
  if (episodeId === null || !Number.isFinite(episodeId)) return null;
  const trimmed = origin.replace(/\/+$/, '');
  if (trimmed === '') return null;
  return `${trimmed}/api/v1/episodes/${episodeId}/progress`;
}
