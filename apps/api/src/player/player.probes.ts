import type { Logger } from '@nestjs/common';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AppConfig } from '../config/config.js';
import type { PlaybackSubtitleDto } from './dto/playback.dto.js';
import { libraryRef, resolveLibraryFile } from './library-file.js';
import { playerUnreachable } from './player.errors.js';
import { playerFileOk, playerFileVerdict, probeFailureNoted } from './player.failures.js';
import type { PlayerFileVerdict, PlayerPort, PlayerSubtitleInfo } from './player.port.js';
import { noSubtitle, subtitleFromInfo } from './player.subtitles.js';

interface ProbeDeps {
  config: AppConfig;
  player: PlayerPort;
  logger: Logger;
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

/**
 * The probe side of playback: "what does this library file carry, and can the player open it?".
 *
 * Two facts live here beside the playback answer — the cached subtitle probe and the remembered
 * file verdict (T47) — because both are keyed by the same canonical path and expire on the same
 * `mtime` rule. The episode list reads the verdict; the playback route reads both.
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
   */
  async probeLibrarySubtitle(
    path: string,
    ref: string,
    notes: string[],
  ): Promise<PlaybackSubtitleDto> {
    const key = `${path}\u0000${fileMtime(path)}`;
    const cached = this.localProbes.get(key);
    if (cached !== undefined && Date.now() - cached.at < LOCAL_SUBTITLE_CACHE_MS) {
      return subtitleFromInfo(cached.info);
    }

    let info: PlayerSubtitleInfo;
    try {
      info = await this.deps.player.localSubtitleInfo(ref);
    } catch (error) {
      // T47: every outcome is also a verdict about the file, remembered for the episode list.
      this.recordVerdict(path, playerFileVerdict(error));
      // 503/404/403 are notes about this file; only a player that did not answer is the 502.
      if (probeFailureNoted(error, path, notes, this.deps.logger)) return noSubtitle();
      throw playerUnreachable(this.deps.logger, 'local subtitle-info', error);
    }

    this.recordVerdict(path, playerFileOk());
    this.rememberProbe(key, info);
    return subtitleFromInfo(info);
  }

  /**
   * The T47 probe: "can the player open this file, right now?" — the second fact beside "the bytes
   * are in place".
   *
   * Called by the importer once the files are placed and by the series screen's retry, so the same
   * path answers the same verdict on both. It never throws: a player that does not answer is a
   * verdict (`player_unreachable`), not a failed import — the file is on disk either way, and the
   * episode row is where the failure belongs. A stack without a player is never judged by its
   * absence.
   */
  async verifyLibraryFile(path: string): Promise<PlayerFileVerdict> {
    const target = resolveLibraryFile(this.deps.config.libraryPath, path);
    // No file, no `mtime` to key a verdict under: `verdictFor` derives this one from the same stat.
    if (target === null) return { ok: false, reason: 'file_missing' };
    if (!this.deps.config.playerEnabled) return playerFileOk();

    try {
      await this.probeLibrarySubtitle(target, libraryRef(target), []);
    } catch {
      // `probeLibrarySubtitle` already recorded the verdict; the 502 it threw belongs to the
      // playback route, not to the import.
    }
    return this.verdictFor(target) ?? playerFileOk();
  }

  /**
   * The remembered verdict of one library file, or `null` when it was never probed (or the file
   * changed since). Cheap and offline: the episode list calls it once per row.
   *
   * A path that does not resolve is **not** silence — it is `file_missing`, the same verdict the
   * playback route reaches from the same stat. `null` reads as "never judged" (`ready`).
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

  /** Drops the verdict and the cached probe of paths a delete removed (T47). */
  forgetFiles(paths: readonly (string | null | undefined)[]): void {
    for (const candidate of paths) {
      if (typeof candidate !== 'string' || candidate.trim() === '') continue;
      const key = resolveLibraryFile(this.deps.config.libraryPath, candidate) ?? resolve(candidate);
      this.fileVerdicts.delete(key);
      const prefix = `${key}\u0000`;
      for (const probeKey of [...this.localProbes.keys()]) {
        if (probeKey.startsWith(prefix)) this.localProbes.delete(probeKey);
      }
    }
  }

  /** Stores one verdict against the canonical file, keyed by its `mtime` at probe time. */
  private recordVerdict(path: string, verdict: PlayerFileVerdict): void {
    const key = resolveLibraryFile(this.deps.config.libraryPath, path);
    if (key === null) return;
    const mtime = fileMtime(key);
    if (mtime === 0) return;
    if (!this.fileVerdicts.has(key) && this.fileVerdicts.size >= FILE_VERDICT_MAX) {
      const oldest = this.fileVerdicts.keys().next().value;
      if (oldest !== undefined) this.fileVerdicts.delete(oldest);
    }
    this.fileVerdicts.set(key, { mtime, verdict });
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

/** `mtime` of a file already proven to be a regular file; `0` when it vanished in the meantime. */
const fileMtime = (path: string): number => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
};
