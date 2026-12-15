import type { Logger } from '@nestjs/common';
import { resolve } from 'node:path';
import type { AppConfig } from '../config/config.js';
import type { PendingPlayerSessionsRepository } from '../db/ports.js';
import { libraryRef, resolveLibraryFile } from './library-file.js';
import { describe } from './player.errors.js';
import type { PlayerPort, PlayerSessionRelease } from './player.port.js';

interface SessionDeps {
  config: AppConfig;
  player: PlayerPort;
  logger: Logger;
  /**
   * S71: the persisted pending set. Present in production (survives a restart);
   * absent in unit specs, where the in-memory map alone is the bookkeeping.
   */
  pendingStore?: PendingPlayerSessionsRepository;
}

/**
 * Upper bound of stops still waiting for the player (T52).
 *
 * A player that stays down for hours must not grow this map with every delete of the session. Past
 * the cap the oldest ref is dropped with a log line: the player will rebuild its cache from the file
 * anyway, and the api's own state (`has_file=0`) already refuses the episode.
 */
const PENDING_SESSIONS_MAX = 64;

/**
 * Pending key of a refused torrent-index purge (spec 49).
 *
 * The persisted set is keyed by the library `ref` of a session stop; a purge has no ref, so it
 * rides the same set under `purge:<hash>:<index>`. A library ref is base64url and can never
 * contain `:`, so the prefix cannot collide with a session stop.
 */
const purgeKey = (hash: string, index: number): string => `purge:${hash}:${index}`;

const parsePurgeKey = (ref: string): { hash: string; index: number } | null => {
  if (!ref.startsWith('purge:')) return null;
  const rest = ref.slice('purge:'.length);
  const separator = rest.lastIndexOf(':');
  if (separator <= 0) return null;
  const index = Number(rest.slice(separator + 1));
  if (!Number.isInteger(index) || index < 0) return null;
  return { hash: rest.slice(0, separator), index };
};

/**
 * The player-side half of a delete (T52): stopping the sessions of files that just left the library
 * and retrying the stops an unreachable player refused.
 *
 * Two things make this safe to call from the delete flow: it never throws (a player that is down is
 * a *pending* stop, not an error, and the user's file is gone either way), and what the api answers
 * about the episode does not depend on it — the row has no file, so `…/playback` refuses it whatever
 * the player still caches. The pending set is mirrored to the database (S71) so an api restart
 * cannot forget a refused stop and leave the player's session/thumbs behind.
 */
export class PlayerSessions {
  /** `ref → attempts` of the player stops an unreachable player refused (T52, S71 persisted). */
  private readonly pendingSessions = new Map<string, number>();
  private hydrated = false;

  constructor(private readonly deps: SessionDeps) {}

  /** Loads the persisted pending set once per process (S71); failure retries next cycle. */
  private async hydrate(): Promise<void> {
    const store = this.deps.pendingStore;
    if (this.hydrated || store === undefined) return;
    try {
      for (const row of await store.listPendingPlayerSessions()) {
        if (!this.pendingSessions.has(row.ref)) this.pendingSessions.set(row.ref, row.attempts);
      }
      this.hydrated = true;
    } catch (error) {
      this.deps.logger.warn(`could not load pending player stops: ${describe(error)}`);
    }
  }

  private async persistUpsert(ref: string, attempts: number): Promise<void> {
    const store = this.deps.pendingStore;
    if (store === undefined) return;
    try {
      await store.upsertPendingPlayerSession(ref, attempts);
    } catch (error) {
      this.deps.logger.warn(`could not persist pending player stop ${ref}: ${describe(error)}`);
    }
  }

  private async persistDelete(ref: string): Promise<void> {
    const store = this.deps.pendingStore;
    if (store === undefined) return;
    try {
      await store.deletePendingPlayerSession(ref);
    } catch (error) {
      this.deps.logger.warn(`could not clear pending player stop ${ref}: ${describe(error)}`);
    }
  }

  /**
   * Stops the player's session of the files that just left the library and drops their cached HLS
   * segments.
   *
   * Both the recorded path and its canonical form are tried: playtime built the player's ref from
   * the `realpath` (`resolveLibraryFile`), while a delete may already have unlinked the file — the
   * ref the player keyed the session by is either of the two, so both are offered and the player
   * answers 404 for the one it does not know.
   */
  async release(paths: readonly (string | null | undefined)[]): Promise<PlayerSessionRelease> {
    await this.hydrate();
    let refused = 0;
    let stopped = 0;
    for (const ref of this.refs(paths)) {
      let accepted = false;
      try {
        accepted = await this.deps.player.stopLibrarySession(ref);
      } catch (error) {
        this.deps.logger.warn(`player stop of ${ref} failed: ${describe(error)}`);
      }
      if (accepted) {
        stopped += 1;
        this.pendingSessions.delete(ref);
        await this.persistDelete(ref);
        continue;
      }
      refused += 1;
      await this.remember(ref);
    }

    if (refused > 0) {
      this.deps.logger.warn(
        `player did not confirm the stop of ${refused} deleted file session(s); ${this.pendingSessions.size} pending for the next cycle`,
      );
    }
    return {
      stopped,
      pending: this.pendingSessions.size,
      incomplete: this.pendingSessions.size > 0,
    };
  }

  /**
   * Purges the player's thumbnails of one torrent file a delete just removed (spec 49).
   *
   * Same contract as `release`: never throws, and a refusal goes to the same persisted pending
   * set (under a `purge:` key) that `retry` drains on the next cycle.
   */
  async purgeTorrentIndex(hash: string, index: number): Promise<boolean> {
    await this.hydrate();
    const key = purgeKey(hash, index);
    let accepted = false;
    try {
      accepted = await this.deps.player.purgeTorrentIndex(hash, index);
    } catch (error) {
      this.deps.logger.warn(`player purge of ${key} failed: ${describe(error)}`);
    }
    if (accepted) {
      this.pendingSessions.delete(key);
      await this.persistDelete(key);
      return true;
    }
    await this.remember(key);
    this.deps.logger.warn(
      `player did not confirm the purge of ${key}; ${this.pendingSessions.size} pending for the next cycle`,
    );
    return false;
  }

  /**
   * Retries the stops an unreachable player refused (T52) and answers how many are still pending.
   *
   * Called by the delete flow (awaited) and by every playback read (not awaited): a stack with no
   * poller still retries, and a playback click never waits on a player that is already known to be
   * slow. Never throws — a stop is bookkeeping, not a request outcome.
   */
  async retry(): Promise<number> {
    await this.hydrate();
    if (this.pendingSessions.size === 0) return 0;

    for (const [ref, attempts] of [...this.pendingSessions]) {
      const purge = parsePurgeKey(ref);
      let stopped = false;
      try {
        stopped =
          purge === null
            ? await this.deps.player.stopLibrarySession(ref)
            : await this.deps.player.purgeTorrentIndex(purge.hash, purge.index);
      } catch (error) {
        this.deps.logger.warn(`player stop retry of ${ref} failed: ${describe(error)}`);
      }
      if (stopped) {
        this.pendingSessions.delete(ref);
        await this.persistDelete(ref);
        this.deps.logger.log(
          purge === null
            ? `player dropped the session of a deleted file after ${attempts} retry(ies)`
            : `player purged the thumbnails of ${ref} after ${attempts} retry(ies)`,
        );
        continue;
      }
      this.pendingSessions.set(ref, attempts + 1);
      await this.persistUpsert(ref, attempts + 1);
    }
    return this.pendingSessions.size;
  }

  /** Refs a delete's paths can carry: the recorded one and the canonical one, deduped. */
  private refs(paths: readonly (string | null | undefined)[]): string[] {
    const refs = new Set<string>();
    for (const candidate of paths) {
      if (typeof candidate !== 'string' || candidate.trim() === '') continue;
      refs.add(libraryRef(resolve(candidate)));
      const canonical = resolveLibraryFile(this.deps.config.libraryPath, candidate);
      if (canonical !== null) refs.add(libraryRef(canonical));
    }
    return [...refs];
  }

  /** Records one refused stop, evicting the oldest ref when the bounded map is full. */
  private async remember(ref: string): Promise<void> {
    if (!this.pendingSessions.has(ref) && this.pendingSessions.size >= PENDING_SESSIONS_MAX) {
      const oldest = this.pendingSessions.keys().next().value;
      if (oldest !== undefined) {
        this.pendingSessions.delete(oldest);
        await this.persistDelete(oldest);
        this.deps.logger.warn(
          `forgetting the oldest pending player stop (${oldest}): the queue is full`,
        );
      }
    }
    const attempts = this.pendingSessions.get(ref) ?? 0;
    this.pendingSessions.set(ref, attempts);
    await this.persistUpsert(ref, attempts);
  }
}
