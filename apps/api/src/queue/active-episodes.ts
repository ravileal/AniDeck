/**
 * The active set of a torrent hash FOR ONE SEASON (S71): the union of the episodes
 * named by the hash's ACTIVE queue rows of that season —
 * `queued|published|downloading|importing`, paused included because the pause
 * marker never changes the state. Settled rows
 * (`imported|cancelled|failed|swapped`) are history, not work, and never count.
 * The set is a (season, episode) set: episode numbers are only meaningful inside
 * their season, so rows of another season on the same hash never flatten into it.
 *
 * This is the single computation behind every wanted publish: the grab's
 * `download.queued.active_episodes`, the extend's `download.files-selected`
 * replace set, the retry republish and the terminal recompute below. (The
 * cancel's sibling lookup stays hash-wide and matches per sibling season —
 * the matcher there is pair-aware.)
 * The port filters by one state at a time, so the lookup asks once per live
 * state and keeps the hash/season match here (the candidate-then-filter shape
 * `findActiveByEpisode` uses). Deleted episodes are absent by construction:
 * the episode delete trims the number from every row that named it.
 */
import { LIVE_DOWNLOAD_STATES, normaliseInfoHash } from '@ravileal/anideck-domain';
import { isUnlabeledBatch } from '../releases/releases.parsed.js';
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
import type { QueueRepository, ReleaseRepository } from '../db/ports.js';
import type { QueueItem } from '../db/types.js';
import type { DownloadEpisodesSelectedPayload } from './dto/grab.events.js';
import type { TransmissionPort } from './transmission.port.js';

/** Every live row carrying this infohash (and season, when given), across all live states. */
export const activeRowsForHash = async (
  queue: QueueRepository,
  infoHash: string,
  season?: number,
): Promise<QueueItem[]> => {
  const normalised = normaliseInfoHash(infoHash);
  const perState = await Promise.all(LIVE_DOWNLOAD_STATES.map((state) => queue.list({ state })));
  return perState
    .flat()
    .filter(
      (row) =>
        row.infoHash !== null &&
        normaliseInfoHash(row.infoHash) === normalised &&
        (season === undefined || row.season === season),
    );
};

/** What the terminal recompute acts through; absent collaborators warn and skip, never throw. */
export interface WantedRecomputeDeps {
  readonly queue: QueueRepository;
  readonly publisher: EventPublisherPort | null | undefined;
  readonly transmission: TransmissionPort | null | undefined;
  readonly releases?: ReleaseRepository | null | undefined;
  readonly warn: (message: string) => void;
}

/**
 * Spec 53 — recompute a torrent's wanted set right after one of its rows reaches a terminal
 * state (`imported|failed|swapped`). The terminal row is already out of the active set, so the
 * union it leaves behind is the whole truth: a non-empty union is republished as
 * `download.files-selected` with the grab-extend idempotency shape (executor applies it as
 * replace); an empty union removes only the torrent entry (`deleteLocalData=false`, the
 * cancel sole-owner mirror) and stamps the terminated row, leaving the pack payload on disk.
 *
 * Best effort by contract: a hub outage (`eventId: null`), a publisher/client throw or a
 * missing collaborator is one warn and no throw escapes — the terminal transition that already
 * landed stays intact, and the next grab recomputes the set on add (self-heal). Cancel never
 * calls this: it already re-selects or removes directly (specs 48/50).
 */
export const recomputeWantedAfterTerminal = async (
  deps: WantedRecomputeDeps,
  terminated: QueueItem,
): Promise<void> => {
  try {
    const infoHash = terminated.infoHash?.trim() ?? '';
    if (infoHash === '') return;
    const normalised = normaliseInfoHash(infoHash);

    // PC-6: REMOVE decision is hash-wide — if ANY season has active rows, keep the torrent.
    // The republish remains season-scoped (only the terminated row's season).
    const activeThisSeason = await activeEpisodesForHash(deps.queue, normalised, terminated.season);
    const activeAnySeason = await activeRowsForHash(deps.queue, normalised);

    if (activeThisSeason.length > 0) {
      // Season has active episodes: republish the season-scoped wanted set.
      if (deps.publisher === null || deps.publisher === undefined) {
        deps.warn(
          `no event publisher configured; wanted set of download ${terminated.id} not republished after its terminal transition`,
        );
        return;
      }
      const release =
        deps.releases != null && terminated.releaseId !== null
          ? await deps.releases.findById(terminated.releaseId)
          : null;
      const seasonAgnostic = release !== null && isUnlabeledBatch(release.parsed);
      const published = await deps.publisher.publish(
        'download.files-selected',
        {
          download_id: terminated.id,
          info_hash: normalised,
          season: terminated.season,
          ...(seasonAgnostic ? { season_agnostic: true } : {}),
          episodes: [...activeThisSeason],
        } satisfies DownloadEpisodesSelectedPayload,
        { idempotencyKey: `${terminated.id}:files:e${activeThisSeason.join('-')}` },
      );
      if (published.eventId === null) {
        deps.warn(
          `hub unavailable republishing the wanted set of download ${terminated.id} after its terminal transition`,
        );
      }
      return;
    }

    // No active episodes in this season. Check if ANY other season has active rows.
    if (activeAnySeason.length > 0) {
      // Another season still needs this torrent: keep it, do not remove.
      deps.warn(
        `download ${terminated.id} season ${terminated.season} ended but torrent ${normalised} retained for other active season(s)`,
      );
      return;
    }

    // No active rows in ANY season: safe to remove the torrent entry-only.
    if (deps.transmission === null || deps.transmission === undefined) {
      deps.warn(
        `no download client configured; torrent entry of download ${terminated.id} not removed after its terminal transition`,
      );
      return;
    }
    await deps.transmission.removeTorrent(normalised, false);
    await deps.queue.markDownloadRemoved(terminated.id, new Date().toISOString());
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.warn(
      `could not recompute the wanted set of download ${terminated.id} after its terminal transition: ${message}`,
    );
  }
};

/** The episodes the hash's active rows of `season` still want, ascending; `[]` without a hash. */
export const activeEpisodesForHash = async (
  queue: QueueRepository,
  infoHash: string | null | undefined,
  season: number,
): Promise<number[]> => {
  if (infoHash === null || infoHash === undefined || infoHash.trim() === '') return [];
  const rows = await activeRowsForHash(queue, infoHash, season);
  return [...new Set(rows.flatMap((row) => row.episodes))]
    .filter((episode) => Number.isInteger(episode) && episode > 0)
    .sort((left, right) => left - right);
};
