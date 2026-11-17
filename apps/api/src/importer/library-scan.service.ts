/**
 * Library scan (task T36): register the files the tracker never imported.
 *
 * Every other writer of `episode_files` is the download path — it knows the series, season and
 * episode because it planned the torrent itself. A library built before the tracker existed has no
 * such plan: the files are on disk, the database does not know them, and `▶ Assistir` answers
 * "nothing to play" for an episode that is right there.
 *
 * This use case closes that gap by *reading* the library:
 *
 *   <LIBRARY_PATH>/<series folder>/[Season N/]<file>.mkv
 *
 * and writing the same row the importer writes — `source_path` and `path` both the real path,
 * `method: 'none'` (nothing was moved, renamed or deleted), `episodes.has_file = 1`. It is strictly
 * read-only on the filesystem: no copy, no rename, no delete, not even a directory creation.
 *
 * Two rules keep it honest:
 *
 * 1. **Never guess.** A folder that names two series, or none, is reported as `ambiguous` and
 *    skipped. A file with no episode number is `ambiguous: no_episode`. A wrong row is worse than a
 *    missing one: it makes the wrong episode playable and hides the real problem.
 * 2. **Never overwrite a choice.** `episode_files` allows one file per episode and the user may
 *    have picked one deliberately (a re-grab after `file.removed`). When a row exists — for this
 *    path or any other — the file counts as `skipped` and the row is left untouched. Running the
 *    scan twice therefore registers nothing the second time.
 *
 * Series matching reuses the repository's own title rules (`normalizeTitle` + `titleMatchScore`,
 * T9.2/T18.1) instead of a second string comparison, so the folder that becomes a series here is the
 * folder the release scorer would accept. The one addition is the short-form rule: a library folder
 * is often the show's common name (`Tokyo Revengers`) while AniList stores the season title
 * (`Tokyo Revengers: Santen Sensou-hen`), and the scorer is one-directional — it asks whether the
 * *release* title contains the alias. A folder whose tokens open a title is therefore accepted, but
 * only from two tokens on, exactly as the scorer refuses a one-word literal matched below the head.
 *
 * Filename → episode is `parseRelease` (`packages/indexers/src/parse.ts`), the same parser the
 * importer uses: it already knows `S04E06`, ` - 06 `, ` - E06 ` and ` 06 [`, and it already refuses
 * to read a year (`19xx`/`20xx`) as an episode number, which is why none of that is re-implemented
 * here.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { normalizeTitle, parseRelease, titleMatchScore } from '@ravileal/anime-tracker-indexers';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { EPISODE_REPOSITORY, QUEUE_REPOSITORY, SERIES_REPOSITORY } from '../db/nest.providers.js';
import type { EpisodeRepository, QueueRepository, SeriesRepository } from '../db/ports.js';
import type { Episode, Series } from '../db/types.js';
import { VIDEO_EXTENSIONS } from './map.js';

/**
 * Extensions the scan accepts: `map.ts`'s set plus `.ts` (MPEG transport stream), which the task
 * names explicitly and which the playback route already treats as a video.
 */
export const LIBRARY_VIDEO_EXTENSIONS: ReadonlySet<string> = new Set([...VIDEO_EXTENSIONS, '.ts']);

/**
 * Files at least this large are episodes. The task's threshold, absolute on purpose: a library has
 * no torrent manifest to compare against, so the size floor is the only signal that separates an
 * episode from a preview or a teaser. Named samples are dropped regardless of size.
 */
export const LIBRARY_MIN_FILE_BYTES = 20 * 1024 * 1024;

/** `Season 4`, `season4`, `Temporada 4` — the season-folder shapes the task and the library use. */
const SEASON_FOLDER_RE = /^(?:season|temporada)\s*(\d{1,2})$/i;
/** `S04` as a folder name. */
const SEASON_FOLDER_SHORT_RE = /^s(\d{1,2})$/i;

const SAMPLE_NAME_RE = /(?:^|[^a-z0-9])sample(?:[^a-z0-9]|$)/i;

/**
 * Score a short library folder earns when its tokens open a series title. Between the scorer's
 * `0.75` (tokens in order) and `0.9` (the alias opens the title): a folder is a name someone typed,
 * not a release name, so it ranks below a release carrying the whole title and above a coincidental
 * token sequence.
 */
export const SHORT_FORM_SCORE = 0.85;

/** Why one path produced no row. Every entry is a path the operator may fix by hand. */
export type LibraryScanReason =
  /** The folder names two or more series with the same score; the scan refuses to pick one. */
  | 'title_ambiguous'
  /** No series title matched the folder at all. */
  | 'title_unknown'
  /** A video file directly under `LIBRARY_PATH`, so no first-level folder names its series. */
  | 'no_series_folder'
  /** The name carries no episode number (a movie, a special, an extra). */
  | 'no_episode'
  /** The episode row could not be materialised (a database refusal, not a naming problem). */
  | 'episode_unavailable';

export interface LibraryScanAmbiguity {
  readonly path: string;
  readonly reason: LibraryScanReason;
}

export interface LibraryScanRequest {
  /** Report what would be written without writing anything. */
  readonly dryRun?: boolean;
  /** Root override; defaults to `LIBRARY_PATH`. */
  readonly path?: string;
}

export interface LibraryScanResult {
  /** Video files considered, after the `.part`/sample/size filters. */
  readonly scanned: number;
  /** Rows written — or, on `dryRun`, rows that would be written. */
  readonly registered: number;
  /** Files whose episode already has a row (this path or another one): never overwritten. */
  readonly skipped: number;
  /** Files (and folders) the scan refused to decide on. */
  readonly ambiguous: LibraryScanAmbiguity[];
  readonly dryRun: boolean;
}

/** A scan that cannot even start: the root is missing or unreadable. */
export class LibraryScanError extends Error {
  constructor(readonly code: 'library_path_missing') {
    super(code);
    this.name = 'LibraryScanError';
  }
}

const isVideoFile = (filePath: string): boolean =>
  LIBRARY_VIDEO_EXTENSIONS.has(path.extname(filePath).toLowerCase());

/** `.part`, samples and system directories (`@eaDir`, `.Trash`) are never episodes. */
const isIgnoredDirectory = (name: string): boolean => name.startsWith('.') || name.startsWith('@');

const isIgnoredFile = (filePath: string): boolean => {
  const base = path.basename(filePath).toLowerCase();
  return base.includes('.part') || SAMPLE_NAME_RE.test(base);
};

/** One file the scan will try to place. */
interface CandidateFile {
  readonly path: string;
  readonly size: number;
}

/**
 * Every alias a folder may match, in the order the release scorer prefers: romaji, english, then
 * the AniList synonyms. Native titles are left out on purpose — a library folder is named in Latin
 * script, so `東京リベンジャーズ` as an alias could only add false positives.
 */
const aliasesOf = (series: Series): string[] => {
  const values = [series.titleRomaji, series.titleEnglish ?? '', ...series.synonyms];
  const aliases: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const trimmed = value.trim();
    const key = trimmed.toLowerCase();
    if (trimmed === '' || seen.has(key)) continue;
    seen.add(key);
    aliases.push(trimmed);
  }
  return aliases;
};

const tokensOf = (normalized: string): string[] =>
  normalized.split(' ').filter((token) => token !== '');

/** `true` when `alias` tokens open with all of `folder` tokens (`Tokyo Revengers` → `… Santen …`). */
const isTokenPrefix = (folderTokens: readonly string[], aliasTokens: readonly string[]): boolean =>
  folderTokens.length >= 2 &&
  aliasTokens.length > folderTokens.length &&
  folderTokens.every((token, index) => aliasTokens[index] === token);

/**
 * Best score one series earns for a folder name: exact (1), the scorer's table (0.6–0.9), or the
 * short-form rule (`SHORT_FORM_SCORE`). Zero when nothing matches.
 */
const scoreFolder = (folder: string, folderTokens: readonly string[], series: Series): number => {
  const normalizedFolder = folderTokens.join(' ');
  let best = 0;

  for (const alias of aliasesOf(series)) {
    const normalizedAlias = normalizeTitle(alias);
    if (normalizedAlias === '') continue;
    if (normalizedAlias === normalizedFolder) return 1;
    if (isTokenPrefix(folderTokens, tokensOf(normalizedAlias))) {
      best = Math.max(best, SHORT_FORM_SCORE);
    }
    // The release scorer's table, run in the direction it was written for: the folder is the
    // "release title" and the series title is the alias.
    best = Math.max(best, titleMatchScore(folder, [alias]).score);
  }

  return best;
};

export interface SeriesFolderMatch {
  readonly series: Series | null;
  readonly reason?: LibraryScanReason;
}

/**
 * Resolve one first-level folder to a series: exact first, then the scorer's table, then the
 * short-form rule. A tie at the top score is refused instead of picking the first row — an episode
 * registered against the wrong series is worse than one left unregistered. Exported so the rule can
 * be read (and tested) without the filesystem.
 */
export function matchSeriesFolder(folder: string, series: readonly Series[]): SeriesFolderMatch {
  const folderTokens = tokensOf(normalizeTitle(folder));
  if (folderTokens.length === 0) return { series: null, reason: 'title_unknown' };

  let bestScore = 0;
  let best: Series[] = [];
  for (const candidate of series) {
    const score = scoreFolder(folder, folderTokens, candidate);
    if (score === 0 || score < bestScore) continue;
    if (score > bestScore) {
      bestScore = score;
      best = [candidate];
      continue;
    }
    best.push(candidate);
  }

  if (bestScore === 0) return { series: null, reason: 'title_unknown' };
  if (best.length > 1) return { series: null, reason: 'title_ambiguous' };
  return { series: best[0] ?? null };
}

/** `Season 4` / `S04` / `Temporada 4` in the path below the series folder, else `null`. */
const seasonFromFolders = (directory: string, seriesFolder: string): number | null => {
  const relative = path.relative(seriesFolder, directory);
  const segments = relative === '' ? [] : relative.split(path.sep);
  for (const segment of segments) {
    const long = SEASON_FOLDER_RE.exec(segment.trim());
    if (long !== null) return Number(long[1]);
    const short = SEASON_FOLDER_SHORT_RE.exec(segment.trim());
    if (short !== null) return Number(short[1]);
  }
  return null;
};

/**
 * Season for one file.
 *
 * Order: the folder structure (`Season 4/`, `S04/`, `Temporada 4/`), then `Sxx` in the name, then
 * the series' own season of the franchise (`series.seasonIndex`) — not a hard-coded `1`. A library
 * folder is flat far more often than not, and Tokyo Revengers' fourth season sits in
 * `Tokyo Revengers/` with files named ` - 02 `: defaulting to `1` would file that episode under a
 * season the series does not have, while `1` stays the answer for a show that is its first season.
 */
export const seasonOfFile = (filePath: string, seriesFolder: string, seriesSeason = 1): number => {
  const fromFolder = seasonFromFolders(path.dirname(filePath), seriesFolder);
  if (fromFolder !== null) return fromFolder;
  const parsed = parseRelease(path.basename(filePath));
  if (typeof parsed.season === 'number' && parsed.season > 0) return parsed.season;
  return seriesSeason > 0 ? seriesSeason : 1;
};

/** First positive episode number `parseRelease` reads from the file name, or `null`. */
export const episodeOfFile = (filePath: string): number | null => {
  const parsed = parseRelease(path.basename(filePath));
  for (const episode of parsed.episodes) {
    if (Number.isInteger(episode) && episode > 0) return episode;
  }
  return null;
};

/** Mutable working copy of the result; narrowed to `LibraryScanResult` on the way out. */
interface MutableScanResult {
  scanned: number;
  registered: number;
  skipped: number;
  ambiguous: LibraryScanAmbiguity[];
  dryRun: boolean;
}

@Injectable()
export class LibraryScanService {
  private readonly logger = new Logger(LibraryScanService.name);
  private readonly libraryRoot: string;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    @Inject(SERIES_REPOSITORY) private readonly series: SeriesRepository,
    @Inject(EPISODE_REPOSITORY) private readonly episodes: EpisodeRepository,
    /**
     * T52: the removal stamp of the queue rows, cleared when the scan registers a file for an episode
     * that was deleted before. Optional because a scan-only caller has no queue to clean.
     */
    @Optional()
    @Inject(QUEUE_REPOSITORY)
    private readonly queue: QueueRepository | null = null,
  ) {
    this.libraryRoot = path.resolve(config.libraryPath);
  }

  /**
   * Walk the library root and register what the database does not know.
   *
   * Files are decided one by one as they are read rather than collected first: a library can hold
   * thousands of files and the only state worth keeping is the per-season episode cache.
   */
  async scan(request: LibraryScanRequest = {}): Promise<LibraryScanResult> {
    const dryRun = request.dryRun === true;
    const root = path.resolve(request.path?.trim() || this.libraryRoot);
    const folders = await this.listSeriesFolders(root);
    const series = await this.series.list();

    const result: MutableScanResult = {
      scanned: 0,
      registered: 0,
      skipped: 0,
      ambiguous: [],
      dryRun,
    };
    // Episodes this run already decided: a second file for the same episode is `skipped`, which is
    // exactly what a second run over the same tree has to answer.
    const claimed = new Set<string>();
    const cache = new Map<string, Map<number, Episode>>();

    for (const folder of folders) {
      const match = matchSeriesFolder(folder.name, series);
      if (match.series === null) {
        result.ambiguous.push({ path: folder.path, reason: match.reason ?? 'title_unknown' });
        continue;
      }

      for (const file of await this.listCandidates(folder.path)) {
        result.scanned += 1;

        const episodeNumber = episodeOfFile(file.path);
        if (episodeNumber === null) {
          result.ambiguous.push({ path: file.path, reason: 'no_episode' });
          continue;
        }

        const season = seasonOfFile(file.path, folder.path, match.series.seasonIndex);
        const key = `${match.series.id}:${season}:${episodeNumber}`;
        if (claimed.has(key)) {
          result.skipped += 1;
          continue;
        }

        const episode = await this.episodeFor(match.series, season, episodeNumber, cache, !dryRun);
        // A dry run never creates the missing episode row either: on it, "no episode" means the
        // file would be registered as soon as the row exists.
        if (episode === null) {
          if (dryRun) {
            claimed.add(key);
            result.registered += 1;
            continue;
          }
          result.ambiguous.push({ path: file.path, reason: 'episode_unavailable' });
          continue;
        }

        // An existing row — for this path or for another file of the same episode — is the user's
        // choice or an earlier import. It is never replaced.
        claimed.add(key);
        if (episode.file !== null) {
          result.skipped += 1;
          continue;
        }

        if (!dryRun) {
          await this.episodes.saveFile({
            episodeId: episode.id,
            // The file is already where it belongs: the same path on both sides, so `file.removed`
            // and the translator both resolve to what is really on disk.
            path: file.path,
            sourcePath: file.path,
            method: 'none',
            size: file.size,
          });
          await this.episodes.setHasFile(episode.id, true);
          // T52: a scan can be what brings an episode back after a delete, so the removal stamp the
          // queue rows carry is cleared here too.
          await this.clearRemovalStamp(match.series.id, season, episodeNumber);
        }
        result.registered += 1;
      }
    }

    this.logger.log(
      `library scan of ${root}${dryRun ? ' (dry run)' : ''}: ${result.scanned} scanned, ` +
        `${result.registered} ${dryRun ? 'would be registered' : 'registered'}, ` +
        `${result.skipped} skipped, ${result.ambiguous.length} ambiguous`,
    );

    if (folders.length === 0) {
      // An empty root is not an error (a fresh install), but it is worth saying out loud: the usual
      // cause is `LIBRARY_PATH` pointing at a directory the api cannot see.
      this.logger.warn(`library scan found no series folder below ${root}`);
    }

    return result;
  }

  /**
   * Clears the "file removed" stamp of an episode the scan just brought back (T52), best effort.
   *
   * The stamp refuses the player's finished torrent of an episode whose library file was deleted;
   * with a file on disk again that is no longer true. A failure only costs a log line — the row is
   * already written, and the next scan or import clears it.
   */
  private async clearRemovalStamp(
    seriesId: number,
    season: number,
    episodeNumber: number,
  ): Promise<void> {
    if (this.queue === null) return;
    try {
      const cleared = await this.queue.clearEpisodeRemoved(seriesId, season, episodeNumber);
      if (cleared > 0) {
        this.logger.log(
          `episode ${episodeNumber} is back on disk: cleared the removal stamp of ${cleared} queue row(s)`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `could not clear the removal stamp of episode ${episodeNumber}: ${describe(error)}`,
      );
    }
  }

  /** First-level directories: the series candidates. A missing root is the only hard failure. */
  private async listSeriesFolders(root: string): Promise<{ name: string; path: string }[]> {
    let entries;
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch {
      this.logger.warn(`library path ${root} cannot be read`);
      throw new LibraryScanError('library_path_missing');
    }

    return entries
      .filter((entry) => entry.isDirectory() && !isIgnoredDirectory(entry.name))
      .map((entry) => ({ name: entry.name, path: path.join(root, entry.name) }))
      .sort((left, right) => left.name.localeCompare(right.name));
  }

  /** Recursive video-file listing with the size and sample filters, sorted for a stable report. */
  private async listCandidates(folder: string): Promise<CandidateFile[]> {
    const found: CandidateFile[] = [];

    const walk = async (current: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(current, { withFileTypes: true });
      } catch {
        // One unreadable subdirectory (permissions, a mount that vanished mid-walk) must not
        // abandon the other two hundred series.
        this.logger.warn(`skipping unreadable directory ${current}`);
        return;
      }

      for (const entry of entries) {
        const fullPath = path.join(current, entry.name);
        if (entry.isDirectory()) {
          if (!isIgnoredDirectory(entry.name)) await walk(fullPath);
          continue;
        }
        if (!entry.isFile() || !isVideoFile(entry.name) || isIgnoredFile(entry.name)) continue;

        const stats = await stat(fullPath);
        if (stats.size < LIBRARY_MIN_FILE_BYTES) continue;
        found.push({ path: fullPath, size: stats.size });
      }
    };

    await walk(folder);
    return found.sort((left, right) => left.path.localeCompare(right.path));
  }

  /**
   * The episode row for `(series, season, number)`, materialised on the spot when the metadata sync
   * never created it — the same courtesy the importer does, so a file can never be dropped for lack
   * of a row. `create` is `false` on a dry run, where a missing row is reported instead of written.
   * The per-season cache keeps a two-hundred-file season to one query.
   */
  private async episodeFor(
    series: Series,
    season: number,
    number: number,
    cache: Map<string, Map<number, Episode>>,
    create: boolean,
  ): Promise<Episode | null> {
    const key = `${series.id}:${season}`;
    let byNumber = cache.get(key);
    if (byNumber === undefined) {
      byNumber = new Map<number, Episode>();
      for (const episode of await this.episodes.listBySeries(series.id, { season })) {
        byNumber.set(episode.number, episode);
      }
      cache.set(key, byNumber);
    }

    const known = byNumber.get(number);
    if (known !== undefined) return known;
    if (!create) return null;

    const [created] = await this.episodes.createMany(series.id, [{ season, number }]);
    if (created === undefined) return null;
    byNumber.set(created.number, created);
    return created;
  }
}

/** Message of an unknown thrown value, for the stamp cleanup's log line. */
const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
