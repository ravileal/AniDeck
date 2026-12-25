import type { AppConfig } from '../config/config.js';
import type { Episode } from '../db/types.js';
import type { PlaybackDto, PlaybackSubtitleDto } from './dto/playback.dto.js';
import { libraryRef, resolveLibraryFile } from './library-file.js';
import type { PlaybackAnswers } from './player.answers.js';
import type { PlayerPort } from './player.port.js';
import type { PlayerProbes } from './player.probes.js';
import { isTranslationDone } from './player.subtitles.js';
import type { TranslationVerdict } from './player.subtitles.js';
import { libraryCandidates } from './player.target.js';
import type { PlaybackTarget } from './player.target.js';
import type { PlayerUrls } from './player.urls.js';

interface LibraryDeps {
  config: AppConfig;
  player: PlayerPort;
  probes: PlayerProbes;
  answers: PlaybackAnswers;
  urls: PlayerUrls;
}

/** Spec 71: the row's latest translation and the recorded path of a library playback. */
interface FilePlaybackOptions {
  origin?: string;
  recordedPath?: string;
  translation?: TranslationVerdict | null;
}

/**
 * The library-file side of playback: an episode that already has a file on disk.
 *
 * T73: this answer wins over the torrent. A queue row is a *download* record — the torrent it names,
 * which the player may still carry, is the remuxed stream of whatever that download produced: its
 * duration is only the part already segmented, and its subtitle probe sees the segmenter's tracks
 * instead of the file's. The imported file is the complete copy, with the full duration and every
 * embedded track, so an episode that has one never plays the torrent.
 */
export class LibraryPlayback {
  constructor(private readonly deps: LibraryDeps) {}

  /**
   * The library file behind a playback target, or `null` when the target has no file on disk.
   *
   * Two shapes reach here: an episode route, which carries the episode (and its `has_file`), and a
   * queue route, which carries the row and the files that row imported — a row that imported a file
   * and still lists a torrent is exactly the case that used to stream the torrent.
   */
  async of(target: PlaybackTarget, title: string, origin?: string): Promise<PlaybackDto | null> {
    if (target.episode !== null) {
      return this.filePlaybackOf(target.episode, title, origin, target.translation);
    }
    const path = target.libraryPath;
    if (path === null || path.trim() === '') return null;
    const file = this.file(path);
    if (file === null) return null;
    return this.filePlayback(file, title, {
      origin,
      recordedPath: path,
      translation: target.translation,
    });
  }

  /**
   * Fallback for the routes that reach the decision with a queue row: a row still downloading is
   * left to the torrent branch (a half-copied file must never be served as "complete"), every other
   * verdict asks the library.
   */
  async fallback(
    target: PlaybackTarget,
    title: string,
    origin?: string,
  ): Promise<PlaybackDto | null> {
    if (target.episode === null || target.row.state === 'downloading') return null;
    return this.playback(target.episode, title, origin, target.translation);
  }

  /**
   * The episode as the file it already is: no torrent, no infohash, no file index.
   *
   * `null` means only one thing — there is no file to serve — and the caller keeps its own verdict;
   * a path that was recorded and has since vanished answers `mode:"none"` with
   * `reason:"file_missing"` instead, never `live`: there is nothing downloading.
   */
  async playback(
    episode: Episode | null,
    title: string | null,
    origin?: string,
    translation: TranslationVerdict | null = null,
  ): Promise<PlaybackDto | null> {
    if (episode === null) return null;
    const playable = await this.filePlaybackOf(episode, title, origin, translation);
    if (playable !== null) return playable;
    if (!episode.hasFile) return null;
    if (libraryCandidates(episode).length === 0) return null;
    return { ...this.deps.answers.base('none', null, null, title, origin), reason: 'file_missing' };
  }

  /** The library file of an episode as a playback, or `null` when there is no usable file on disk. */
  private async filePlaybackOf(
    episode: Episode | null,
    title: string | null,
    origin?: string,
    translation: TranslationVerdict | null = null,
  ): Promise<PlaybackDto | null> {
    if (episode === null) return null;
    const candidates = libraryCandidates(episode);
    // T47: `has_file` is the server's own statement that this episode has a file. A row that says
    // otherwise never plays from a path left on disk, and the verdict/probe of that path is dropped
    // so a later import cannot inherit it.
    if (!episode.hasFile) {
      await this.deps.probes.forgetFiles(candidates);
      return null;
    }
    for (const candidate of candidates) {
      const file = this.file(candidate);
      if (file !== null) {
        return this.filePlayback(file, title ?? '', {
          origin,
          recordedPath: episode.file?.path ?? candidate,
          translation,
        });
      }
    }
    // The recorded file is gone: its cached probe (and any failure verdict) is a fact about a file
    // that no longer exists, so it goes away with it.
    await this.deps.probes.forgetFiles(candidates);
    return null;
  }

  /** Absolute real path of a library file inside `LIBRARY_PATH`, or `null` when unusable. */
  private file(path: string): string | null {
    return resolveLibraryFile(this.deps.config.libraryPath, path);
  }

  /**
   * `mode:"file"` answer for a library file, with the local deep link.
   *
   * The ref is the absolute path in base64url — the player decodes it and validates it against its
   * own `LIBRARY_ROOT`, so both containers must mount the library at the same path.
   *
   * T52: `enabled` is the player's verdict about this exact file, not a URL the config could build.
   * A refusal (a 404 for the ref, a path that is not a regular file inside the library) leaves
   * `enabled:false` with the reason, so the screen never opens a player over a file the player just
   * said it cannot serve.
   */
  private async filePlayback(
    path: string,
    title: string,
    options: FilePlaybackOptions = {},
  ): Promise<PlaybackDto> {
    const { origin, recordedPath = path, translation = null } = options;
    const ref = libraryRef(path);
    const notes = ['library_file'];
    const hls = this.deps.urls.localHls(ref, origin);
    if (hls === null) notes.push('player_url_unset');

    // T41: the library file gets the same probe the torrent pair gets. The answer used to be a
    // blind `{state:"none"}`, so the screen painted "sem legenda" over a file carrying PT-BR.
    const subtitle = await this.probeSubtitle(path, ref, notes, { recordedPath, translation });

    const enabled = this.verdictNotes(path, hls, notes);
    return {
      // T47/T52: a file the player could not confirm it can serve is not "enabled".
      enabled,
      mode: 'file',
      hash: null,
      file_index: null,
      title,
      hls_url: hls,
      subtitle,
      playerUrl: this.deps.urls.localPlayer(ref, origin),
      playerBaseUrl: this.deps.urls.publicBase(origin),
      playerToken: this.deps.config.playerToken,
      reason: notes.join(','),
    };
  }

  /**
   * The verdict of that probe (or of the remembered one for a cached probe): `ok` only when the
   * player answered about this file. Without a public URL there is nothing to play even when the
   * player is reachable, so the missing-URL note is enough (spec 58 keeps it unverified).
   */
  private verdictNotes(path: string, hls: string | null, notes: string[]): boolean {
    const verdict = this.deps.probes.verdictFor(path);
    if (verdict === null) {
      if (hls !== null) notes.push('player_unverified');
    } else if (!verdict.ok && verdict.reason !== null) notes.push(verdict.reason);
    return hls !== null && verdict?.ok === true;
  }

  /**
   * Spec 71: a successful background translation replaces the file on disk, but the player may
   * still answer from its per-path cache. Drop the player's local session first, and only when it
   * confirmed the drop ask again past AniDeck's own 30 s probe cache.
   */
  private async probeSubtitle(
    path: string,
    ref: string,
    notes: string[],
    options: { recordedPath: string; translation: TranslationVerdict | null },
  ): Promise<PlaybackSubtitleDto> {
    const { recordedPath, translation } = options;
    const probe = (force = false) =>
      this.deps.probes.probeLibrarySubtitle(path, ref, notes, { recordedPath, force });
    const subtitle = await probe();
    if (subtitle.state !== 'none' || !isTranslationDone(translation)) return subtitle;
    return (await this.stopStaleSession(ref)) ? probe(true) : subtitle;
  }

  /** Best-effort drop of the player's cached session for a replaced file; never throws. */
  private async stopStaleSession(ref: string): Promise<boolean> {
    try {
      return await this.deps.player.stopLibrarySession(ref);
    } catch {
      return false;
    }
  }
}
