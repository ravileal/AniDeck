import type { Logger } from '@nestjs/common';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AppConfig } from '../config/config.js';
import type { EpisodeRepository } from '../db/ports.js';
import type { EpisodeFile } from '../db/types.js';
import type { PlaybackSubtitleDto } from './dto/playback.dto.js';
import { libraryRef, resolveLibraryFile } from './library-file.js';
import { playerUnreachable } from './player.errors.js';
import {
  playerFileOk,
  playerFileVerdict,
  probeFailureNoted,
  settleFilePlayback,
  verdictFromPlayback,
} from './player.failures.js';
import type {
  PlayerFileIdentity,
  PlayerFileVerdict,
  PlayerPort,
  PlayerSubtitleInfo,
} from './player.port.js';
import { noSubtitle, subtitleFromInfo } from './player.subtitles.js';

interface ProbeDeps {
  config: AppConfig;
  player: PlayerPort;
  logger: Logger;
  /** Persisted verdict store (spec 58); absent only in isolated probes with no database. */
  episodes?: EpisodeRepository | null;
}

/**
 * How long a library-file probe is trusted (T41).
 *
 * The verdict is a fact about a file on disk, and the file can be replaced while the screen is
 * open, so the cache is short and keyed by the file's own `mtime`: a new mtime is a new key and the
 * player is asked again. This keeps a screen with several cards from probing the same file on every
 * poll without ever serving a stale track list for a changed file.
 */
export const LOCAL_SUBTITLE_CACHE_MS = 30_000;

/** Upper bound of cached probes, so a huge library cannot grow the map without limit. */
const LOCAL_SUBTITLE_CACHE_MAX = 128;

/** Upper bound of remembered file verdicts, for the same reason as the probes above (T47). */
const FILE_VERDICT_MAX = 128;

/** Canonical identity of one library file (spec 58: path + size + mtime). */
export const fileIdentityOf = (libraryPath: string, path: string): PlayerFileIdentity | null => {
  const target = resolveLibraryFile(libraryPath, path);
  if (target === null) return null;
  try {
    const stats = statSync(target);
    if (!stats.isFile()) return null;
    // Spec 60: the identity is recorded with an integral `mtimeMs` (rounded to the millisecond),
    // so the value persisted in `episode_files.playback_mtime` round-trips through the storage
    // without losing the last float64 bit. `playbackIdentityMatches` rounds both sides, so
    // pre-fraction rows stay valid until the next re-probe rewrites them.
    return { path: target, size: stats.size, mtimeMs: Math.round(stats.mtimeMs) };
  } catch {
    return null;
  }
};

/**
 * Whether the stack can serve playback at all: an enabled player and a public origin to build a
 * playable URL from (spec 58: a verdict is only `ready` on such a stack).
 */
export const playbackConfigured = (
  config: Pick<AppConfig, 'playerEnabled' | 'playerUrl'>,
): boolean => config.playerEnabled && config.playerUrl.trim() !== '';

/**
 * The verdict a persisted episode file row currently represents (spec 58).
 *
 * `null` means unverified: no verdict recorded, the player was never configured, or the identity
 * snapshot no longer matches the bytes on disk (the file was replaced). A recorded path that no
 * longer resolves is `file_missing`, which the episode list maps to `no_file`. A persisted `ready`
 * on a stack whose playback config is now disabled or has no public URL is never advertised as
 * ready: the config changed, so the row falls back to `unverified`.
 */
export const resolveStoredFileVerdict = (
  file: EpisodeFile | null | undefined,
  config: Pick<AppConfig, 'libraryPath' | 'playerEnabled' | 'playerUrl'>,
): PlayerFileVerdict | null => {
  if (file === null || file === undefined) return null;
  const identity = fileIdentityOf(config.libraryPath, file.path);
  if (identity === null) return { ok: false, reason: 'file_missing' };
  const verdict = verdictFromPlayback(file.playback, identity);
  if (verdict?.ok === true && !playbackConfigured(config)) return null;
  return verdict;
};

/**
 * The probe side of playback: "what does this library file carry, and can the player open it?".
 *
 * Two facts live here beside the playback answer — the cached subtitle probe and the remembered
 * file verdict (T47) — because both are keyed by the same canonical path and expire on the same
 * `mtime` rule. The episode list reads the verdict; the playback route reads both.
 *
 * Spec 58 makes the file verdict durable: every probe records it against the file's identity in
 * `episode_files` too, so a restart or an eviction cannot turn silence into `ready`.
 */
export class PlayerProbes {
  /** `path\0mtime → probe`, valid for `LOCAL_SUBTITLE_CACHE_MS` (T41). */
  private readonly localProbes = new Map<string, { at: number; info: PlayerSubtitleInfo }>();
  /** `realpath → verdict` of the last probe of that exact file (T47). */
  private readonly fileVerdicts = new Map<string, { mtime: number; verdict: PlayerFileVerdict }>();

  constructor(private readonly deps: ProbeDeps) {}

  /**
   * `GET /api/local/subtitle-info?ref=…`, cached for `LOCAL_SUBTITLE_CACHE_MS` per file **and
   * mtime**.
   *
   * A library file that cannot be probed is still a playable file: a 503 (not segmented yet) or a
   * 404 (the file vanished between the stat and the call) is a note, never a failed playback. A 403
   * is the player refusing the path (a different library mount on each side, typically) — the log
   * names that refusal with the path the player rejected, and the answer still does not 502. Only a
   * player that does not answer at all is the documented 502 — the same split the torrent branch
   * uses.
   *
   * Spec 71: `force` bypasses the 30 s cache for one probe after the player's session was dropped,
   * so a replaced file is judged fresh; the answer is stored in the cache as usual.
   */
  async probeLibrarySubtitle(
    path: string,
    ref: string,
    notes: string[],
    options: { recordedPath?: string; force?: boolean } = {},
  ): Promise<PlaybackSubtitleDto> {
    const key = `${path}\u0000${fileMtime(path)}`;
    if (options.force !== true) {
      const cached = this.cachedProbe(key);
      if (cached !== undefined) return subtitleFromInfo(cached);
    }

    let info: PlayerSubtitleInfo;
    try {
      info = await this.deps.player.localSubtitleInfo(ref);
    } catch (error) {
      // T47 + spec 58: every outcome is also a verdict about the file, remembered and persisted.
      await this.recordVerdict(path, playerFileVerdict(error), options.recordedPath ?? path);
      // 503/404/403 are notes about this file; only a player that did not answer is the 502.
      if (probeFailureNoted(error, path, notes, this.deps.logger)) return noSubtitle();
      throw playerUnreachable(this.deps.logger, 'local subtitle-info', error);
    }

    await this.recordVerdict(path, playerFileOk(), options.recordedPath ?? path);
    this.rememberProbe(key, info);
    return subtitleFromInfo(info);
  }

  /** The cached probe for a `path\0mtime` key, or `undefined` when absent or older than the TTL. */
  private cachedProbe(key: string): PlayerSubtitleInfo | undefined {
    const cached = this.localProbes.get(key);
    if (cached === undefined || Date.now() - cached.at >= LOCAL_SUBTITLE_CACHE_MS) return undefined;
    return cached.info;
  }

  /**
   * The T47 probe: "can the player open this file, right now?" — the second fact beside "the bytes
   * are in place".
   *
   * Called by the importer once the files are placed and by the series screen's retry, so the same
   * path answers the same verdict on both. It never throws: a player that does not answer is a
   * verdict (`player_unreachable`), not a failed import — the file is on disk either way, and the
   * episode row is where the failure belongs. A stack without playback configured returns `null`
   * (no judgment, hence `unverified`), never a fabricated `ready` (spec 58).
   */
  async verifyLibraryFile(path: string): Promise<PlayerFileVerdict | null> {
    const target = resolveLibraryFile(this.deps.config.libraryPath, path);
    if (target === null) {
      await this.forgetFiles([path]);
      return { ok: false, reason: 'file_missing' };
    }
    if (!playbackConfigured(this.deps.config)) return null;

    try {
      await this.probeLibrarySubtitle(target, libraryRef(target), [], { recordedPath: path });
    } catch {
      // `probeLibrarySubtitle` already recorded the verdict; the 502 it threw belongs to the
      // playback route, not to the import.
    }
    return this.verdictFor(target);
  }

  /**
   * The remembered verdict of one library file, or `null` when it was never probed (or the file
   * changed since). Cheap and offline: the episode list calls it once per row.
   *
   * A path that does not resolve is **not** silence — it is `file_missing`, the same verdict the
   * playback route reaches from the same stat.
   */
  verdictFor(path: string): PlayerFileVerdict | null {
    const key = resolveLibraryFile(this.deps.config.libraryPath, path);
    if (key === null) return { ok: false, reason: 'file_missing' };
    const entry = this.fileVerdicts.get(key);
    if (entry === undefined) return null;
    // A new mtime is a new file: yesterday's verdict cannot speak for it (T41's rule, T47's use).
    if (entry.mtime !== fileMtime(key)) {
      this.fileVerdicts.delete(key);
      return null;
    }
    return entry.verdict;
  }

  /** Drops the verdict and the cached probe of paths a delete removed (T47, spec 58). */
  async forgetFiles(paths: readonly (string | null | undefined)[]): Promise<void> {
    const named: string[] = [];
    for (const candidate of paths) {
      if (typeof candidate !== 'string' || candidate.trim() === '') continue;
      named.push(candidate);
      const key = resolveLibraryFile(this.deps.config.libraryPath, candidate) ?? resolve(candidate);
      this.fileVerdicts.delete(key);
      const prefix = `${key}\u0000`;
      for (const probeKey of [...this.localProbes.keys()]) {
        if (probeKey.startsWith(prefix)) this.localProbes.delete(probeKey);
      }
    }
    if (this.deps.episodes && named.length > 0) {
      await this.deps.episodes.clearFilePlaybackByPaths(named);
    }
  }

  /**
   * Records one verdict in memory and against the persisted file row (spec 58).
   *
   * The persisted write is skipped when playback cannot be served (player disabled or no public
   * URL): an unplayable stack does not get to claim `ready`. With a previous `ready` record and the
   * same identity, `settleFilePlayback` keeps it across a transient `player_unreachable` failure
   * only; a refusal replaces it.
   *
   * `identityPath` is the canonical `realpath` the probe used; `recordedPath` is the
   * `episode_files.path` the row was written with (which may be a symlinked library path). Lookup
   * and persist go through the recorded row path, so a symlinked `LIBRARY_PATH` keeps its verdict.
   */
  private async recordVerdict(
    identityPath: string,
    verdict: PlayerFileVerdict,
    recordedPath: string = identityPath,
  ): Promise<void> {
    const identity = fileIdentityOf(this.deps.config.libraryPath, identityPath);
    if (identity === null) {
      await this.forgetFiles(
        recordedPath === identityPath ? [identityPath] : [recordedPath, identityPath],
      );
      return;
    }
    if (!playbackConfigured(this.deps.config)) return;

    const repo = this.deps.episodes ?? null;
    let previous: EpisodeFile | null = null;
    if (repo) previous = await repo.findFileByPath(recordedPath);
    const settled = settleFilePlayback(previous?.playback ?? null, identity, verdict);
    const effective = settled === null ? null : verdictFromPlayback(settled, identity);
    this.storeMemory(identity, effective);
    if (repo) await repo.saveFilePlaybackByPath(recordedPath, settled);
  }

  /** Stores one verdict against the canonical file, keyed by its `mtime` at probe time. */
  private storeMemory(identity: PlayerFileIdentity, verdict: PlayerFileVerdict | null): void {
    if (verdict === null) {
      this.fileVerdicts.delete(identity.path);
      return;
    }
    if (!this.fileVerdicts.has(identity.path) && this.fileVerdicts.size >= FILE_VERDICT_MAX) {
      const oldest = this.fileVerdicts.keys().next().value;
      if (oldest !== undefined) this.fileVerdicts.delete(oldest);
    }
    this.fileVerdicts.set(identity.path, { mtime: identity.mtimeMs, verdict });
  }

  /** Stores one probe, evicting the oldest entry when the bounded map is full. */
  private rememberProbe(key: string, info: PlayerSubtitleInfo): void {
    if (this.localProbes.size >= LOCAL_SUBTITLE_CACHE_MAX) {
      const oldest = this.localProbes.keys().next().value;
      if (oldest !== undefined) this.localProbes.delete(oldest);
    }
    this.localProbes.set(key, { at: Date.now(), info });
  }
}

/**
 * `mtime` of a file already proven to be a regular file; `0` when it vanished in the meantime.
 *
 * Rounded to whole milliseconds — the same integral clock `fileIdentityOf` records (spec 60). The
 * remembered verdict (`verdictFor`) and the probe cache are keyed against it, and an integral
 * stored identity would never equal the raw fractional stat value under a strict comparison.
 */
const fileMtime = (path: string): number => {
  try {
    return Math.round(statSync(path).mtimeMs);
  } catch {
    return 0;
  }
};
