import type { Logger } from '@nestjs/common';
import { resolve } from 'node:path';
import type { AppConfig } from '../config/config.js';
import { libraryRef, resolveLibraryFile } from './library-file.js';
import { describe } from './player.errors.js';
import type { PlayerPort, PlayerSessionRelease } from './player.port.js';

interface SessionDeps {
  config: AppConfig;
  player: PlayerPort;
  logger: Logger;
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
 * The player-side half of a delete (T52): stopping the sessions of files that just left the library
 * and retrying the stops an unreachable player refused.
 *
 * Two things make this safe to call from the delete flow: it never throws (a player that is down is
 * a *pending* stop, not an error, and the user's file is gone either way), and what the api answers
 * about the episode does not depend on it — the row has no file, so `…/playback` refuses it whatever
 * the player still caches.
 */
export class PlayerSessions {
  /** `ref → attempts` of the player stops an unreachable player refused (T52). */
  private readonly pendingSessions = new Map<string, number>();

  constructor(private readonly deps: SessionDeps) {}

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
        continue;
      }
      refused += 1;
      this.remember(ref);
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
   * Retries the stops an unreachable player refused (T52) and answers how many are still pending.
   *
   * Called by the delete flow (awaited) and by every playback read (not awaited): a stack with no
   * poller still retries, and a playback click never waits on a player that is already known to be
   * slow. Never throws — a stop is bookkeeping, not a request outcome.
   */
  async retry(): Promise<number> {
    if (this.pendingSessions.size === 0) return 0;

    for (const [ref, attempts] of [...this.pendingSessions]) {
      let stopped = false;
      try {
        stopped = await this.deps.player.stopLibrarySession(ref);
      } catch (error) {
        this.deps.logger.warn(`player stop retry of ${ref} failed: ${describe(error)}`);
      }
      if (stopped) {
        this.pendingSessions.delete(ref);
        this.deps.logger.log(
          `player dropped the session of a deleted file after ${attempts} retry(ies)`,
        );
        continue;
      }
      this.pendingSessions.set(ref, attempts + 1);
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
  private remember(ref: string): void {
    if (!this.pendingSessions.has(ref) && this.pendingSessions.size >= PENDING_SESSIONS_MAX) {
      const oldest = this.pendingSessions.keys().next().value;
      if (oldest !== undefined) {
        this.pendingSessions.delete(oldest);
        this.deps.logger.warn(
          `forgetting the oldest pending player stop (${oldest}): the queue is full`,
        );
      }
    }
    this.pendingSessions.set(ref, this.pendingSessions.get(ref) ?? 0);
  }
}
