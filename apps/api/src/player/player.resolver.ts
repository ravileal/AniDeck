import { NotFoundException, type Logger } from '@nestjs/common';
import { isLiveDownloadState, normaliseInfoHashOrNull } from '@ravileal/anideck-domain';
import type { AppConfig } from '../config/config.js';
import type { EpisodeRepository, QueueRepository, ReleaseRepository } from '../db/ports.js';
import { isUnlabeledBatch } from '../releases/releases.parsed.js';
import type { Episode, QueueItem, QueueItemWithContext } from '../db/types.js';
import type { PlaybackDto } from './dto/playback.dto.js';
import type { LibraryPlayback } from './player.library.js';
import {
  ensurePlayerEnabled,
  playerUnreachable,
  requireEpisodeId,
  requireQueueId,
} from './player.errors.js';
import type { PlaybackAnswers } from './player.answers.js';
import type { PlayerPort, PlayerTorrent } from './player.port.js';
import { resolveStoredFileVerdict } from './player.probes.js';
import type { PlayerProbes } from './player.probes.js';
import type { PlayerSessions } from './player.sessions.js';
import type { SubtitleDecision } from './player.subtitle-decision.js';
import type { TranslationVerdict } from './player.subtitles.js';
import { deletedFromLibrary, isLive, playbackTargetOf, pickProducingRow } from './player.target.js';
import type { PlaybackTarget } from './player.target.js';
import type { PlayerUrls } from './player.urls.js';
import { pickVideoIndex } from './thumb.js';

interface ResolverDeps {
  config: AppConfig;
  player: PlayerPort;
  episodes: EpisodeRepository;
  queue: QueueRepository;
  /** Release provenance for the torrent's row — resolves the unlabeled-batch rule. */
  releases?: ReleaseRepository;
  library: LibraryPlayback;
  answers: PlaybackAnswers;
  urls: PlayerUrls;
  subtitles: SubtitleDecision;
  sessions: PlayerSessions;
  probes: PlayerProbes;
  logger: Logger;
}

/**
 * The resolve side of playback: turning `GET /api/v1/episodes/:id/playback` and
 * `GET /api/v1/queue/:id/playback` into one decision.
 *
 * One rule set for both routes: an *episode* is resolved to the queue row that produced it (the same
 * "newest row covering this episode" rule the download and subtitle-status routes use), a *queue
 * row* is used as is. Everything after that — the torrent in the player, the video index, the mode
 * and the subtitle verdict — is decided once, in `playbackOf`, so the two routes cannot drift.
 *
 * Errors are the three the contract names and nothing else: `503 player_disabled`, `404 not_found`
 * and `502 player_unreachable`. A raw 500 is never a documented outcome.
 */
export class PlaybackResolver {
  constructor(private readonly deps: ResolverDeps) {}

  /** `GET /api/v1/episodes/:id/playback`. */
  async episode(rawId: string, origin?: string): Promise<PlaybackDto> {
    ensurePlayerEnabled(this.deps.config.playerEnabled);
    // T52: a playback read is also the retry of a stop the player refused after a delete. It is not
    // awaited — the answer already refuses an episode with no file, whatever the player caches.
    void this.deps.sessions.retry();
    const id = requireEpisodeId(rawId);

    const episode = await this.deps.episodes.findById(id);
    if (episode === null) throw new NotFoundException({ error: 'not_found' });

    // T47: this route *is* the retry of a preparation failure. A file whose last probe failed is
    // probed again before answering, so a player that is back clears the verdict the episode list
    // shows — and one that is still down leaves it, which is what keeps the row out of "pronto".
    await this.reverifyFailedFile(episode);

    const row = await this.producingRow(episode);
    if (row === null) {
      // No torrent ever produced this episode: it may still be sitting in the library (imported by
      // an earlier flow or registered by the library scan), which the player serves as a file.
      return (
        (await this.deps.library.playback(episode, episode.title, origin)) ??
        this.deps.answers.unplayable('no_download', episode.title, origin)
      );
    }

    // T45/T47: `has_file` is the only authority on whether there is a library file to play; a
    // download still in flight keeps `assistir enquanto baixa` exactly as before.
    const fileRemoved = deletedFromLibrary(row, episode.number);
    if (!episode.hasFile && !isLiveDownloadState(row.state)) {
      if (fileRemoved) this.logRemovedFile(row, `episode ${episode.id}`);
      return this.deps.answers.unplayable('no_file', episode.title, origin);
    }

    const translation = await this.translationOf(row.id);
    return this.playbackOf(playbackTargetOf(row, episode, translation, fileRemoved), origin);
  }

  /** `GET /api/v1/queue/:id/playback`. */
  async queue(rawId: string, origin?: string): Promise<PlaybackDto> {
    ensurePlayerEnabled(this.deps.config.playerEnabled);
    const id = requireQueueId(rawId);

    const row = await this.deps.queue.findById(id);
    if (row === null) throw new NotFoundException({ error: 'not_found' });

    const [translation, files] = await Promise.all([
      this.translationOf(row.id),
      this.importedFiles(row),
    ]);
    const file = files.at(0) ?? null;

    return this.playbackOf(
      {
        row,
        episode: null,
        translation,
        libraryPath: file?.path ?? null,
        // A pack's imported files are keyed by episode, not by torrent path, so no torrent name is
        // known here; `streamPlayback` still knows the episode when the row names exactly one.
        torrentPath: null,
        // T47: the row imported files and now has none, with the removal recorded — the payload was
        // deleted from the library, so its finished torrent is not played as a file.
        fileRemoved: file === null && (row.removedEpisodes?.length ?? 0) > 0,
      },
      origin,
    );
  }

  /**
   * The whole decision, in one place. `row` is the queue row the playback belongs to; `episode`
   * contributes the title fallback, the library file and the permanent-translation identity.
   */
  private async playbackOf(target: PlaybackTarget, origin?: string): Promise<PlaybackDto> {
    const notes: string[] = [];
    const hash = normaliseInfoHashOrNull(target.row.infoHash);
    const title = target.episode?.title ?? '';

    // T73: the library file answers first, before the torrent is even looked at (see `LibraryPlayback`).
    // The one case that keeps the torrent is a row still *downloading*, where the bytes on disk are
    // not the complete copy yet (`assistir enquanto baixa` plays the stream being produced).
    if (target.row.state !== 'downloading') {
      const library = await this.deps.library.of(target, title, origin);
      if (library !== null) return library;
    }

    if (hash === null) {
      return (
        (await this.deps.library.fallback(target, title, origin)) ??
        this.deps.answers.unplayable('no_info_hash', title)
      );
    }

    return this.streamPlayback(target, hash, title, notes, origin);
  }

  /**
   * The torrent half: the player's list, the video index, the live/file mode and the subtitle verdict.
   *
   * A missing torrent or an unknown file is a verdict about this episode, not an outage, so it is a
   * `none` answer and not a 502 — unless the library file is on disk, which is exactly what a
   * finished-and-removed download leaves behind.
   */
  private async streamPlayback(
    target: PlaybackTarget,
    hash: string,
    title: string,
    notes: string[],
    origin?: string,
  ): Promise<PlaybackDto> {
    const torrent = await this.findTorrent(hash);
    if (torrent === null) {
      return (
        (await this.deps.library.fallback(target, title, origin)) ?? {
          ...this.deps.answers.base('none', hash, null, title, origin),
          reason: 'torrent_not_in_player',
        }
      );
    }

    // The episode asked for: the target's episode, else the single episode a queue row names
    // (a one-episode grab answered by the queue route). Without either, no episode is asked for
    // and `pickVideoIndex` keeps its historical fallback for a whole-pack row.
    const [onlyRowEpisode] = target.row.episodes;
    const requested =
      target.episode !== null
        ? { episode: target.episode.number, season: target.episode.season }
        : target.row.episodes.length === 1 && onlyRowEpisode !== undefined
          ? { episode: onlyRowEpisode, season: target.row.season }
          : null;
    const unlabeledBatch = await this.isUnlabeledBatch(target.row.releaseId);
    const fileIndex = pickVideoIndex(torrent, target.torrentPath, requested, {
      unlabeledBatch,
    });
    if (fileIndex === null) {
      return (
        (await this.deps.library.fallback(target, torrent.name, origin)) ?? {
          ...this.deps.answers.base('none', hash, null, torrent.name, origin),
          reason: 'file_unknown',
        }
      );
    }

    return this.torrentAnswer(target, torrent, fileIndex, notes, origin);
  }

  private async isUnlabeledBatch(releaseId: number | null): Promise<boolean> {
    if (this.deps.releases === undefined || releaseId === null) return false;
    const release = await this.deps.releases.findById(releaseId);
    return release !== null && isUnlabeledBatch(release.parsed);
  }

  /** The torrent the player carries, or `null` when its list answered without it. */
  private async findTorrent(hash: string): Promise<PlayerTorrent | null> {
    let torrents: PlayerTorrent[];
    try {
      torrents = await this.deps.player.listTorrents();
    } catch (error) {
      throw playerUnreachable(this.deps.logger, 'listTorrents', error);
    }
    return torrents.find((candidate) => normaliseInfoHashOrNull(candidate.hash) === hash) ?? null;
  }

  /** `live`/`file` answer for a torrent the player carries at a known video index. */
  private async torrentAnswer(
    target: PlaybackTarget,
    torrent: PlayerTorrent,
    fileIndex: number,
    notes: string[],
    origin?: string,
  ): Promise<PlaybackDto> {
    const hash = torrent.hash;
    const title = target.episode?.title ?? '';
    const mode = isLive(target.row, torrent) ? 'live' : 'file';
    // T47 + T45 union: a removed library file is not played from the player's completed torrent, and
    // the refusal keeps the `no_file` answer the episode route already gives. A torrent still
    // downloading is a *new* download of the episode, so it keeps the live path.
    if (mode === 'file' && target.fileRemoved) {
      this.logRemovedFile(
        target.row,
        target.episode === null ? `queue row ${target.row.id}` : `episode ${target.episode.id}`,
      );
      return this.deps.answers.unplayable('no_file', title, origin, hash);
    }

    const hls = this.deps.urls.hls(hash, fileIndex, origin);
    if (hls === null) notes.push('player_url_unset');

    const subtitle = await this.deps.subtitles.decide(hash, fileIndex, target, notes);
    return {
      // T47: `enabled` is not "the route answered", it is "there is something to open".
      enabled: hls !== null,
      mode,
      hash,
      file_index: fileIndex,
      title: torrent.name !== '' ? torrent.name : title,
      hls_url: hls,
      subtitle,
      playerUrl: this.deps.urls.public(origin),
      playerBaseUrl: this.deps.urls.publicBase(origin),
      playerToken: this.deps.config.playerToken,
      ...(notes.length === 0 ? {} : { reason: notes.join(',') }),
    };
  }

  /** The queue row that produced an episode (T71's rule lives in `pickProducingRow`). */
  private async producingRow(episode: Episode): Promise<QueueItemWithContext | null> {
    const rows = await this.deps.queue.listBySeriesWithContext(episode.seriesId);
    return pickProducingRow(rows, episode);
  }

  /** The newest translation delivery of one row, or `null` when the translator never answered. */
  private async translationOf(downloadId: string): Promise<TranslationVerdict | null> {
    const translations = await this.deps.queue.findTranslations([downloadId]);
    return translations.get(downloadId) ?? null;
  }

  /** Library files of a queue row (one query); `[]` for a row that imported nothing yet. */
  private async importedFiles(row: QueueItem): Promise<{ episode: number; path: string }[]> {
    const files = await this.deps.queue.listImportedFiles([row]);
    return files.get(row.id) ?? [];
  }

  /**
   * Probes a file again only when its last verdict was a failure (T47).
   *
   * The playback route is the retry the screen offers for a preparation failure ("Tentar
   * novamente"), so a file that was judged broken is judged again on every playback read — never a
   * file that already passed, which would cost a probe per click for no answer.
   */
  private async reverifyFailedFile(episode: Episode): Promise<void> {
    const file = episode.file;
    if (!episode.hasFile || file === null || file === undefined) return;
    // Spec 58: read the persisted verdict against the current file identity, not process memory.
    const verdict = resolveStoredFileVerdict(file, this.deps.config);
    if (verdict === null || verdict.ok || verdict.reason === 'file_missing') return;
    await this.deps.probes.verifyLibraryFile(file.path);
  }

  /**
   * T47's log line: the player may still carry the finished torrent, but it is not the library copy
   * of this episode any more. One line per refusal, so an operator sees why a row that looks
   * "Baixado" in the queue answers `no_file`.
   */
  private logRemovedFile(row: QueueItem, subject: string): void {
    this.deps.logger.log(
      `playback: ${subject} has no library file (removed from ${row.id}); the player's torrent is not played as a file`,
    );
  }
}
