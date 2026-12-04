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
 * The rules live in `library-scan.rules.ts` (folder → series, filename → episode) and the walk in
 * `library-scan.files.ts`; this service is the loop that decides, one file at a time, and writes.
 * Files are decided as they are read rather than collected first: a library can hold thousands of
 * files and the only state worth keeping is the per-season episode cache.
 *
 * **Adoption (`adopt: true`).** A library that predates the tracker has folders no `series` row
 * answers for, and the scan refuses them as `title_unknown` — correct, but it means nothing is ever
 * registered. The opt-in flag closes that with the smallest possible surface: for each first-level
 * folder nothing matched, the folder's own name becomes the series title and the row is created
 * through the same repository the add flow uses, with the metadata resolved through the same
 * AniList port (`ANILIST_CLIENT`). AniList answering nothing — offline, rate-limited, or a name it
 * does not know — is a degraded adoption, not a failure: the row carries the folder name and the
 * synthetic negative id `pendingAnilistId` marks it as metadata-pending. The naming rules are never
 * loosened: adopting a *series* is not guessing an *episode*, so `no_episode` and `no_series_folder`
 * stay refusals, and a folder that ties between two tracked series stays `title_ambiguous`.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import path from 'node:path';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { EPISODE_REPOSITORY, QUEUE_REPOSITORY, SERIES_REPOSITORY } from '../db/nest.providers.js';
import type { EpisodeRepository, QueueRepository, SeriesRepository } from '../db/ports.js';
import type { Episode, Series } from '../db/types.js';
import { ANILIST_CLIENT } from '../series/series.providers.js';
import type { AniListPort } from '../series/series.providers.js';
import { LibraryAdoption } from './library-scan.adopt.js';
import { isAdoptable } from './library-scan.adoptable.js';
import { listCandidates, listSeriesFolders } from './library-scan.files.js';
import type { CandidateFile } from './library-scan.files.js';
import { LibraryLinker } from './library-scan.link.js';
import { episodeOfFile, matchSeriesFolder, seasonOfFile } from './library-scan.rules.js';
import { seriesTitleFromFolder } from './library-scan.adopt.rules.js';
import type {
  LibraryScanAdoption,
  LibraryScanAmbiguity,
  LibraryScanReason,
  LibraryScanRequest,
  LibraryScanResult,
} from './library-scan.rules.js';

export {
  LIBRARY_MIN_FILE_BYTES,
  LIBRARY_VIDEO_EXTENSIONS,
  LibraryScanError,
  SHORT_FORM_SCORE,
  episodeOfFile,
  matchSeriesFolder,
  seasonOfFile,
} from './library-scan.rules.js';
export type {
  LibraryScanAdoption,
  LibraryScanAmbiguity,
  LibraryScanReason,
  LibraryScanRequest,
  LibraryScanResult,
} from './library-scan.rules.js';

/** Mutable working copy of the result; narrowed to `LibraryScanResult` on the way out. */
interface MutableScanResult {
  scanned: number;
  registered: number;
  skipped: number;
  ambiguous: LibraryScanAmbiguity[];
  adopted: LibraryScanAdoption[];
  dryRun: boolean;
}

/** What one run accumulates across folders: the claim set and the per-season episode cache. */
interface ScanState {
  readonly dryRun: boolean;
  /** `adopt` asked for this run: a `title_unknown` folder becomes a series instead of a refusal. */
  readonly adopt: boolean;
  /**
   * The library as this run sees it: the stored rows plus every row this run adopted, so the
   * second folder of one title matches the series the first one created instead of creating another.
   */
  series: Series[];
  /** Episodes this run already decided: a second file for one is `skipped`, run two included. */
  readonly claimed: Set<string>;
  readonly cache: Map<string, Map<number, Episode>>;
  /** Stand-in ids for the series a dry run did not create, so two previews never share a claim. */
  previewId: number;
}

@Injectable()
export class LibraryScanService {
  private readonly logger = new Logger(LibraryScanService.name);
  private readonly libraryRoot: string;
  private readonly adoption: LibraryAdoption;
  private readonly linker: LibraryLinker;
  /** The run in flight (or the last one): `scan` chains on it so two runs never interleave. */
  private tail: Promise<unknown> = Promise.resolve();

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
    /**
     * The AniList client the add flow uses (`ANILIST_CLIENT`): adoption resolves a folder's metadata
     * through the same port, never a provider of its own. Optional so the scan works without it —
     * every adopted row then carries the folder name and reports its metadata as pending.
     */
    @Optional()
    @Inject(ANILIST_CLIENT)
    private readonly aniList: AniListPort | null = null,
  ) {
    this.libraryRoot = path.resolve(config.libraryPath);
    this.adoption = new LibraryAdoption(series, aniList, this.logger);
    this.linker = new LibraryLinker(episodes, queue, this.logger);
  }

  /**
   * Walk the library root and register what the database does not know.
   *
   * One run at a time, boot or manual: a second caller waits for the run in flight instead of
   * walking the same tree twice. That is also what keeps the boot scan (T91) and a `POST
   * /api/v1/library/scan` from racing on the same files — the importer is covered separately, by
   * the conditional insert in `LibraryLinker`.
   */
  async scan(request: LibraryScanRequest = {}): Promise<LibraryScanResult> {
    const run = this.tail.then(() => this.runScan(request));
    // The chain must survive a failed run, or one bad scan would reject every later call.
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async runScan(request: LibraryScanRequest): Promise<LibraryScanResult> {
    const dryRun = request.dryRun === true;
    const root = path.resolve(request.path?.trim() || this.libraryRoot);
    const folders = await listSeriesFolders(root, this.logger);
    const series = await this.series.list();

    const result: MutableScanResult = {
      scanned: 0,
      registered: 0,
      skipped: 0,
      ambiguous: [],
      adopted: [],
      dryRun,
    };
    const state: ScanState = {
      dryRun,
      adopt: request.adopt === true,
      series: [...series],
      claimed: new Set(),
      cache: new Map(),
      previewId: -1,
    };

    for (const folder of folders) await this.scanFolder(folder, result, state);

    this.report(root, folders.length, result);
    return result;
  }

  /**
   * Resolve one folder to a series and decide every candidate file below it.
   *
   * The candidates are read before the folder is adopted (T96): a folder a delete just emptied —
   * or one that only ever held a stray text file — has nothing to register, and adopting it would
   * recreate the series the user just deleted as an empty ghost. Adoption is a deed for a folder
   * whose files the database does not know, so "no file" means "nothing to adopt".
   */
  private async scanFolder(
    folder: { name: string; path: string },
    result: MutableScanResult,
    state: ScanState,
  ): Promise<void> {
    const candidates = await listCandidates(folder.path, this.logger);
    const match = matchSeriesFolder(folder.name, state.series);
    if (!isAdoptable(match.series !== null, candidates.length)) {
      this.logger.log(
        `library scan: ${folder.path} holds no episode file, nothing to adopt (${match.reason ?? 'title_unknown'})`,
      );
      return;
    }
    const reason = match.reason ?? 'title_unknown';
    const series = match.series ?? (await this.adoptFolder(folder, reason, result, state));
    if (series === null) {
      result.ambiguous.push({ path: folder.path, reason });
      return;
    }

    for (const file of candidates) {
      result.scanned += 1;
      await this.scanFile(folder.path, file, series, result, state);
    }
  }

  /**
   * Adopt one folder into a series (T36, `adopt: true`).
   *
   * Only `title_unknown` is adoptable. `title_ambiguous` means two tracked series both answer the
   * folder: the folder name is a naming problem the operator has to settle, and creating a third
   * row would hide it. `null` when this run did not ask for adoption, or when the row could not be
   * written at all — the caller then reports the original refusal, never a silent success.
   *
   * Idempotency has three guards, in order: the folder's own normalized title against the rows this
   * run can see (a second run finds the series the first one created), the same rule inside AniList
   * (`pickMetadataCandidate`), and the unique index behind `series.create`.
   */
  private async adoptFolder(
    folder: { name: string; path: string },
    reason: LibraryScanReason,
    result: MutableScanResult,
    state: ScanState,
  ): Promise<Series | null> {
    if (!state.adopt || reason !== 'title_unknown') return null;
    const title = seriesTitleFromFolder(folder.name);
    if (title === '') return null;

    const adopted = await this.adoption.adopt(folder, title, {
      dryRun: state.dryRun,
      previewId: state.previewId,
    });
    if (adopted === null) return null;
    if (state.dryRun) state.previewId -= 1;

    state.series.push(adopted.series);
    result.adopted.push({
      path: folder.path,
      seriesId: state.dryRun ? null : adopted.series.id,
      title: adopted.series.titleRomaji,
      metadataPending: adopted.metadataPending,
    });
    return adopted.series;
  }

  /**
   * Decide one file: no number is `no_episode`; a second file for an episode is `skipped`; an
   * existing row is never replaced; otherwise the row is written (or counted, on a dry run).
   */
  private async scanFile(
    seriesFolder: string,
    file: CandidateFile,
    series: Series,
    result: MutableScanResult,
    state: ScanState,
  ): Promise<void> {
    const episodeNumber = episodeOfFile(file.path);
    if (episodeNumber === null) {
      result.ambiguous.push({ path: file.path, reason: 'no_episode' });
      return;
    }

    const season = seasonOfFile(file.path, seriesFolder, series.seasonIndex);
    const key = `${series.id}:${season}:${episodeNumber}`;
    if (state.claimed.has(key)) {
      result.skipped += 1;
      return;
    }

    const episode = await this.episodeFor(
      series,
      season,
      episodeNumber,
      state.cache,
      !state.dryRun,
    );
    // A dry run never creates the missing episode row either: on it, "no episode" means the file
    // would be registered as soon as the row exists.
    if (episode === null) {
      if (state.dryRun) {
        state.claimed.add(key);
        result.registered += 1;
      } else {
        result.ambiguous.push({ path: file.path, reason: 'episode_unavailable' });
      }
      return;
    }

    // An existing row — for this path or for another file of the same episode — is the user's
    // choice or an earlier import. `LibraryLinker` never replaces it.
    state.claimed.add(key);
    const outcome = await this.linker.link(
      { series, season, episodeNumber, episode, file },
      state.dryRun,
    );
    if (outcome === 'skipped') {
      result.skipped += 1;
      return;
    }
    result.registered += 1;
  }

  /** The summary line, plus the warning that makes an empty root visible. */
  private report(root: string, folderCount: number, result: MutableScanResult): void {
    const dryRun = result.dryRun;
    const adopted = result.adopted.length;
    const pending = result.adopted.filter((entry) => entry.metadataPending).length;
    this.logger.log(
      `library scan of ${root}${dryRun ? ' (dry run)' : ''}: ${result.scanned} scanned, ` +
        `${result.registered} ${dryRun ? 'would be registered' : 'registered'}, ` +
        `${result.skipped} skipped, ${result.ambiguous.length} ambiguous, ` +
        `${adopted} ${dryRun ? 'would be adopted' : 'adopted'}` +
        (pending === 0 ? '' : ` (${pending} with metadata pending)`),
    );

    if (folderCount === 0) {
      // An empty root is not an error (a fresh install), but it is worth saying out loud: the usual
      // cause is `LIBRARY_PATH` pointing at a directory the api cannot see.
      this.logger.warn(`library scan found no series folder below ${root}`);
    }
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

    // The row follows the series' own switch: an unmonitored series (every adopted one) must not
    // gain monitored episodes behind the user's back.
    const [created] = await this.episodes.createMany(series.id, [
      { season, number, monitored: series.monitored },
    ]);
    if (created === undefined) return null;
    byNumber.set(created.number, created);
    return created;
  }
}
