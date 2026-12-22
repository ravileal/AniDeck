/**
 * Which torrent files a set of (season, episodes) targets names (S71).
 *
 * The one matcher every "wanted" recomputation shares — the pack grab extend publishing a
 * replace selection and the cancel re-selecting a shared torrent for its siblings. Matching
 * goes through `fileNamesEpisode` on the basename, the same rule the pack preview and the
 * player use, so the three surfaces can never disagree about which file an episode names.
 */
import { fileNamesEpisode } from '../scoring/scoring.preview.pack.js';
import type { TorrentFile } from './transmission.port.js';

/** Basename of a torrent file name: the pack folder must not leak an episode into every file. */
export const torrentBasename = (name: string): string =>
  name.replace(/\\/g, '/').split('/').pop()?.trim() ?? '';

/** One season's episode targets: the files naming any of them are wanted. */
export interface EpisodeFileTarget {
  readonly season: number;
  readonly episodes: readonly number[];
}

/**
 * Indices of the files naming at least one target episode, ascending, plus the target
 * episodes no file names (`missing`) — a replace selection must not be published while a
 * target has no file, or it would silently unselect the episode it failed to match.
 */
export const selectedFileIndices = (
  files: readonly TorrentFile[],
  targets: readonly EpisodeFileTarget[],
): { indices: number[]; missing: number[] } => {
  const wanted = new Set<number>();
  const covered = new Set<number>();
  for (const file of files) {
    const name = torrentBasename(file.name);
    for (const target of targets) {
      for (const episode of target.episodes) {
        if (fileNamesEpisode(name, episode, target.season)) {
          wanted.add(file.index);
          covered.add(episode);
        }
      }
    }
  }
  const missing = [
    ...new Set(targets.flatMap((target) => target.episodes).filter((ep) => !covered.has(ep))),
  ].sort((left, right) => left - right);
  return { indices: [...wanted].sort((left, right) => left - right), missing };
};
