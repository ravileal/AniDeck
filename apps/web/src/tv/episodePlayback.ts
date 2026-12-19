import { isLiveDownloadState } from '../../../../packages/domain/src/playback-rules.js';
import type { PlaybackDTO } from '../api/types';
import type { TvEpisode } from './tvSeriesApi';

/**
 * The playback answers this screen holds, and the episode identity each one was read for.
 *
 * The screen used to keep a plain `episodeId -> PlaybackDTO` map that only ever grew (Onda 0, the
 * bug measured on the live TV): `null` from a read meant "no answer", so an entry stayed forever, and
 * an episode whose file was deleted by another client hours later kept the `playable` it had before
 * the delete — a row with no `Baixar` (it was "playable"), no `Excluir` (no file) and no reason.
 *
 * The rule here is that an answer belongs to an **identity**, not to an episode id. The identity is
 * the data a mutation changes: the id, whether there is a file, and the queue row the answer was
 * built from. A read that answers `null` keeps the last answer (T74: one failed read must never blank
 * the rest of the season) — but only while the identity is the same one it was read for.
 */

/** A playback answer, with the identity it was read for. */
export interface PlaybackEntry {
  readonly key: string;
  readonly playback: PlaybackDTO;
}

/** One read's outcome: the identity it asked about, and the answer (or `null` when it failed). */
export interface PlaybackAnswer {
  readonly episodeId: number;
  readonly key: string;
  readonly playback: PlaybackDTO | null;
}

/**
 * `true` while the episode's covering download is still on its way. The canonical list includes
 * `importing`: bytes are all here but the file has not landed. `imported` with no file is settled
 * and must never make the card call the episode playable.
 */
export function hasLiveDownload(episode: Pick<TvEpisode, 'download'>): boolean {
  const download = episode.download ?? null;
  return download !== null && isLiveDownloadState(download.state);
}

/**
 * The persisted playback verdict, as the cache identity sees it (spec 58).
 *
 * The DTO state/reason is part of the identity on purpose: retrying a probe changes the verdict
 * while the episode id, file and queue row stay the same, and a cached `/playback` answer read
 * before the verdict must be dropped instead of painting the old (or invented) readiness.
 */
const playbackVerdictOf = (episode: Pick<TvEpisode, 'playback'>): string => {
  const state = episode.playback?.state ?? 'unverified';
  const reason = episode.playback?.reason ?? null;
  return reason === null ? state : `${state}:${reason}`;
};

/**
 * What identifies the playback answer of one episode.
 *
 * `null` means the question is not worth asking (no persisted row, or neither a file nor a queue row
 * behind it). Otherwise: `id:file|live:<queue state>|<phase>:<verdict>` — every fact a mutation
 * changes while the screen is open, so a delete, an import, a queued grab or a new playback verdict
 * is a *different* answer.
 */
export function episodePlaybackKey(
  episode: Pick<TvEpisode, 'id' | 'hasFile' | 'download' | 'playback'>,
): string | null {
  if (episode.id === null) return null;
  const download = episode.download ?? null;
  if (episode.hasFile !== true && download === null) return null;
  const queue = download === null ? 'none' : `${download.state}|${download.phase ?? ''}`;
  return `${episode.id}:${episode.hasFile === true ? 'file' : 'live'}:${queue}:${playbackVerdictOf(episode)}`;
}

/** The identities of a season, in the order the list shows it. */
export function playbackIdentities(
  episodes: readonly Pick<TvEpisode, 'id' | 'hasFile' | 'download' | 'playback'>[],
): ReadonlyMap<number, string> {
  const identities = new Map<number, string>();
  for (const episode of episodes) {
    const key = episodePlaybackKey(episode);
    if (key !== null && episode.id !== null) identities.set(episode.id, key);
  }
  return identities;
}

/**
 * The cache after one round of reads.
 *
 * Two rules, and both are a bug if inverted: an entry survives only while the identity it was read
 * for is the identity the episode has now (that is the invalidation), and an answer that came back
 * `null` changes nothing (that is T74 — a failed read never blanks the rows that answered before).
 * An answer that arrives for an identity the season has already left is dropped instead of stored:
 * it describes a file that is no longer there.
 */
export function mergePlaybackAnswers(
  current: Readonly<Record<number, PlaybackEntry>>,
  answers: readonly PlaybackAnswer[],
  identities: ReadonlyMap<number, string>,
): Readonly<Record<number, PlaybackEntry>> {
  const next: Record<number, PlaybackEntry> = {};
  for (const [rawId, entry] of Object.entries(current)) {
    const episodeId = Number(rawId);
    if (identities.get(episodeId) === entry.key) next[episodeId] = entry;
  }
  for (const answer of answers) {
    if (answer.playback === null) continue;
    if (identities.get(answer.episodeId) !== answer.key) continue;
    next[answer.episodeId] = { key: answer.key, playback: answer.playback };
  }
  return next;
}

/**
 * The answer that applies to this episode **right now**, or `null` when there is none.
 *
 * The identity check is repeated here on purpose: the season read and the merge run in different
 * commits, and the render in between must not paint an answer the episode has already outlived.
 */
export function playbackFor(
  entries: Readonly<Record<number, PlaybackEntry>>,
  episode: Pick<TvEpisode, 'id' | 'hasFile' | 'download' | 'playback'>,
): PlaybackDTO | null {
  const { id } = episode;
  if (id === null) return null;
  const key = episodePlaybackKey(episode);
  if (key === null) return null;
  const entry = entries[id];
  if (entry === undefined || entry.key !== key) return null;
  return entry.playback;
}

/**
 * The same rule for a caller that only holds an id — the ring's card, which carries the verbs but not
 * the queue row. `identities` is the season's own map, so the answer still has to match the identity
 * the row was rendered from.
 */
export function playbackForId(
  entries: Readonly<Record<number, PlaybackEntry>>,
  identities: ReadonlyMap<number, string>,
  episodeId: number | null,
): PlaybackDTO | null {
  if (episodeId === null) return null;
  const key = identities.get(episodeId);
  if (key === undefined) return null;
  const entry = entries[episodeId];
  if (entry === undefined || entry.key !== key) return null;
  return entry.playback;
}
