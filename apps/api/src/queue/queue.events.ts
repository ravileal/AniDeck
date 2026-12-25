/**
 * Queue event subscribers and the on-demand progress tick (T4.3, T25.1, T26.1).
 *
 * `complete` is the domain work of `POST /api/v1/events/download.completed`, `recordSubtitleStatus`
 * the domain work of `POST /api/v1/events/subtitle.status`, and `refreshProgress` the hub activity
 * behind the queue's refresh button. None of them is a state-machine read.
 */
import { BadGatewayException, Logger } from '@nestjs/common';
import type { OnApplicationBootstrap } from '@nestjs/common';
import { IMPORT_ELIGIBLE_STATES, normaliseInfoHash } from '@ravileal/anideck-domain';
import type { EventPublisherPort } from '@ravileal/anideck-event-hub';
import type { QueueItem } from '../db/types.js';
import type { ReleaseRepository } from '../db/ports.js';
import { IMPORT_ERRORS, toFailure } from '../importer/importer.errors.js';
import { findEpisodeDownload } from '../series/series.episodes.js';
import type { DownloadCompletedPayload } from './importer.port.js';
import { IMPORT_FAILED, PROGRESS_TICK_SLUG, PROGRESS_TICK_TIMEOUT_MS } from './queue.contracts.js';
import type {
  CompletionOutcome,
  SubtitleStatusOutcome,
  SubtitleStatusPayload,
} from './queue.contracts.js';
import type { QueueEventDeps } from './queue.ports.js';
import { recomputeWantedAfterTerminal } from './active-episodes.js';
import type { TransmissionPort } from './transmission.port.js';
import { fetchWithTrace } from '../common/trace-fetch.js';
import type { TranslationService } from '../translation/translation.service.js';

/**
 * The subscriber deps plus the spec-53 recompute collaborators. Optional so every existing
 * construction site (tests, boot wiring predating the recompute) keeps compiling; an absent
 * publisher/client makes the recompute warn-and-skip instead of failing the import. `translation`
 * is optional for the same reason: the import hook is best effort and a construction without the
 * service simply skips it.
 */
export type QueueEventServiceDeps = QueueEventDeps & {
  readonly publisher?: EventPublisherPort | null;
  readonly transmission?: TransmissionPort | null;
  readonly releases?: ReleaseRepository | null;
  readonly translation?: TranslationService | null;
};

/** The two terminal answers `complete` can give before the importer is involved. */
const completionState = (item: QueueItem): CompletionOutcome | null => {
  if (item.state === 'imported') {
    return { ok: true, imported: true, reason: 'already_imported' };
  }
  if (item.state !== 'importing' && !IMPORT_ELIGIBLE_STATES.includes(item.state)) {
    return { ok: true, imported: false, reason: 'not_eligible' };
  }
  return null;
};

/** The `status`/`file` pair of a subtitle delivery, or `null` for a malformed one. */
const subtitleTarget = (
  payload: SubtitleStatusPayload,
): { status: string; file: string } | null => {
  if (payload === null || typeof payload !== 'object') return null;
  const status = typeof payload.status === 'string' ? payload.status.trim() : '';
  const file =
    typeof payload.file === 'string'
      ? payload.file
      : typeof payload.path === 'string'
        ? payload.path
        : '';
  return { status, file: file.trim() };
};

/** The infohash a completion payload reports, whichever spelling the producer used. */
const reportedHash = (payload: DownloadCompletedPayload): string =>
  typeof payload.hash === 'string'
    ? payload.hash
    : typeof payload.info_hash === 'string'
      ? payload.info_hash
      : '';

/**
 * The in-flight lock key of a delivery, taken BEFORE the row is resolved: the normalised
 * infohash when the payload carries one, else its `download_id`; `''` when it carries neither
 * (the resolved row's own id key, registered after resolution, is the fallback then).
 */
const primaryLockKey = (payload: DownloadCompletedPayload): string => {
  if (payload === null || typeof payload !== 'object') return '';
  const hash = normaliseInfoHash(reportedHash(payload));
  if (hash !== '') return `hash:${hash}`;
  const downloadId = typeof payload.download_id === 'string' ? payload.download_id.trim() : '';
  return downloadId === '' ? '' : `id:${downloadId}`;
};

/** Message of an unknown thrown value, for log lines that must never throw themselves. */
const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export class QueueEventService implements OnApplicationBootstrap {
  private readonly logger = new Logger(QueueEventService.name);
  /** Lock key → the import flight still running for it. One flight registers every key it owns. */
  private readonly inFlight = new Map<string, Promise<void>>();
  /** The boot sweep in flight, if any; concurrent callers join it instead of sweeping twice. */
  private sweepRun: Promise<void> | null = null;

  constructor(private readonly deps: QueueEventServiceDeps) {}

  /**
   * Nest's hook: start the stuck-`importing` sweep, never await it — the boot must not wait for
   * imports to finish copying (the `LibraryBootScanService` pattern).
   */
  onApplicationBootstrap(): void {
    void this.sweepImporting();
  }

  /**
   * Crash recovery: re-dispatch `complete()` for every row still sitting in `importing`, the
   * state a crash mid-import leaves behind and neither the watchdog nor the read-path recovery
   * can see. `complete()` already accepts `importing`, so the row simply imports again; the
   * in-flight lock keeps a sweep that races a live delivery from importing twice. Never throws.
   */
  sweepImporting(): Promise<void> {
    this.sweepRun ??= this.sweepImportingOnce().finally(() => {
      this.sweepRun = null;
    });
    return this.sweepRun;
  }

  /** Resolves when every import dispatched so far has settled — the tests' only clock. */
  async whenIdle(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.all([...this.inFlight.values()]);
    }
  }

  /**
   * Domain work of `POST /api/v1/events/download.completed`.
   *
   * The claim is synchronous and the import is not: resolve the row, apply the early-outs and
   * persist `→importing` BEFORE answering, then dispatch the import in the background and answer
   * `accepted`. The hub gives up after 30 s and retries — answering only after a ~1 GB copy made
   * every retry launch a concurrent copy of the same file. After the 2xx the hub does not retry,
   * so the import's outcome is observable on the row (`imported|failed|downloading`), never on
   * this response.
   *
   * Never answers 4xx for a torrent that is not ours: an unknown download is a 200
   * `unknown_download`, otherwise the hub would retry forever. A repeated delivery of an item that
   * already imported is a no-op (`already_imported`) and must not call the importer again; a
   * duplicate arriving while the first import is still in flight answers `already_importing` at
   * once, without waiting for the flight and without importing a second time.
   *
   * A matching item walks `published|downloading → importing → imported`; an importer rejection or
   * throw leaves it `failed` with the importer's message in `lastError` (T6.2 also writes a
   * blocklist row there). `importing` is accepted so a hub retry after a crash can finish the job.
   * A `cancelled` item is not import-eligible, so its completion answers `not_eligible` and never
   * imports.
   */
  async complete(payload: DownloadCompletedPayload): Promise<CompletionOutcome> {
    const primaryKey = primaryLockKey(payload);
    if (primaryKey !== '' && this.inFlight.has(primaryKey)) {
      return { ok: true, imported: false, reason: 'already_importing' };
    }

    // Reserve the lock BEFORE resolving (the `WatchPreparer.start` pattern): a duplicate arriving
    // while this claim is still reading the row sees the key and answers at once. The flight
    // promise settles when the claim releases it early or the background import settles it.
    let settleFlight: () => void = () => undefined;
    const flight = new Promise<void>((resolve) => {
      settleFlight = resolve;
    });
    const keys = new Set<string>();
    if (primaryKey !== '') {
      this.inFlight.set(primaryKey, flight);
      keys.add(primaryKey);
    }
    const releaseFlight = (): void => {
      for (const key of keys) {
        if (this.inFlight.get(key) === flight) this.inFlight.delete(key);
      }
      settleFlight();
    };

    try {
      const item = await this.resolveDownload(payload);
      if (item === null) {
        releaseFlight();
        return { ok: true, imported: false, reason: 'unknown_download' };
      }

      // Register the resolved row as well: a duplicate spelled with the other identity
      // (`download_id` instead of hash, or the row id alone) still finds this flight.
      const idKey = `id:${item.id}`;
      const conflicting = this.inFlight.get(idKey);
      if (conflicting !== undefined && conflicting !== flight) {
        releaseFlight();
        return { ok: true, imported: false, reason: 'already_importing' };
      }
      if (conflicting === undefined) {
        this.inFlight.set(idKey, flight);
        keys.add(idKey);
      }

      const early = completionState(item);
      if (early !== null) {
        releaseFlight();
        return early;
      }

      let current = item;
      if (current.state !== 'importing') {
        const importing = await this.deps.queue.transition(item.id, 'importing', {
          lastError: null,
        });
        if (importing === null) {
          releaseFlight();
          return { ok: true, imported: false, reason: 'unknown_download' };
        }
        current = importing;
      }

      // Fire-and-forget: the claim above is the synchronous contract; a background failure is
      // logged and lands on the row, never on this response or the process.
      void this.runImport(current, payload)
        .catch((error: unknown) => {
          this.logger.error(
            `import of download ${item.id} threw outside the importer: ${describeError(error)}`,
          );
        })
        .finally(() => {
          releaseFlight();
        });
      return { ok: true, imported: false, reason: 'accepted' };
    } catch (error) {
      releaseFlight();
      throw error;
    }
  }

  /**
   * Spec 53: once the row is terminal, its torrent's wanted set no longer has a publisher —
   * republish the still-active union (or drop the entry when nobody is left). Never throws:
   * the transition already landed and must stay intact.
   */
  private async recomputeWanted(item: QueueItem): Promise<void> {
    await recomputeWantedAfterTerminal(
      {
        queue: this.deps.queue,
        publisher: this.deps.publisher ?? null,
        transmission: this.deps.transmission ?? null,
        releases: this.deps.releases ?? null,
        warn: (message) => this.logger.warn(message),
      },
      item,
    );
  }

  /** The background half of `complete()`: the import and its final transition, on the row. */
  private async runImport(item: QueueItem, payload: DownloadCompletedPayload): Promise<void> {
    try {
      const result = await this.deps.importer.import(item, payload);
      if (!result.imported) {
        await this.deps.queue.transition(item.id, 'failed', { lastError: IMPORT_FAILED });
        await this.recomputeWanted(item);
        return;
      }
      await this.deps.queue.transition(item.id, 'imported', { lastError: null });
      await this.recomputeWanted(item);
      await this.enqueueTranslations(item, result.files);
    } catch (error) {
      const failure = toFailure(error);
      // A completion that fires before the payload is on disk (grab/watch race: the player or a
      // probe answers while the download client is still at 0%) is transient by contract — the
      // row goes back to `downloading` with the reason visible, and the watchdog/recovery
      // completes it again once the files actually land. Failing it here stranded the grab.
      // `requested_files_missing` is the same race on a shared pack torrent (stale 100%).
      if (
        failure.code === IMPORT_ERRORS.downloadDirMissing ||
        failure.code === IMPORT_ERRORS.requestedFilesMissing
      ) {
        this.logger.warn(
          `import of download ${item.id} deferred: ${failure.code} (payload not on disk yet)`,
        );
        await this.deps.queue.transition(item.id, 'downloading', { lastError: failure.code });
        return;
      }
      this.logger.error(`import of download ${item.id} failed: ${failure.code}`);
      await this.deps.queue.transition(item.id, 'failed', {
        lastError: failure.code === '' ? IMPORT_FAILED : failure.code,
      });
      await this.recomputeWanted(item);
    }
  }

  /**
   * Task 3: every placed file becomes a translation job, best effort. The import row is already
   * durable; a translation failure is one log line and never changes the row or the answer.
   */
  private async enqueueTranslations(item: QueueItem, files: readonly string[]): Promise<void> {
    const translation = this.deps.translation;
    if (translation === null || translation === undefined) return;
    for (const path of files) {
      try {
        await translation.enqueueForFile({ path, seriesId: item.seriesId, source: 'import' });
      } catch (error) {
        this.logger.warn(`could not enqueue translation for ${path}: ${describeError(error)}`);
      }
    }
  }

  /** One sweep pass; see `sweepImporting`. Claims are awaited, imports run in the background. */
  private async sweepImportingOnce(): Promise<void> {
    let rows: QueueItem[];
    try {
      rows = await this.deps.queue.list({ state: 'importing' });
    } catch (error) {
      this.logger.warn(`importing-row recovery sweep did not list rows: ${describeError(error)}`);
      return;
    }
    if (rows.length === 0) return;
    this.logger.log(`re-dispatching ${rows.length} row(s) stuck in importing`);
    for (const row of rows) {
      try {
        await this.complete({
          download_id: row.id,
          ...(row.infoHash === null || row.infoHash.trim() === '' ? {} : { hash: row.infoHash }),
        });
      } catch (error) {
        this.logger.error(
          `re-dispatch of stuck importing row ${row.id} failed: ${describeError(error)}`,
        );
      }
    }
  }

  /**
   * Domain work of `POST /api/v1/events/subtitle.status` (T26.1).
   *
   * The delivery names a file, never a download: the translator only knows the path it worked on.
   * The path is resolved to the `episode_files` row (exact, else by basename — the translator may
   * see the library under another mount), that row names the episode, and the newest queue row
   * covering that episode is the one the queue screen shows (the same rule
   * `GET …/episodes/:season/:number/download` uses, so the two can never disagree).
   *
   * Everything that does not resolve still answers 200 with `recorded:false`: the hub retries a
   * non-2xx forever, and a file the tracker never imported is not an error it could fix by trying
   * again.
   */
  async recordSubtitleStatus(payload: SubtitleStatusPayload): Promise<SubtitleStatusOutcome> {
    const target = subtitleTarget(payload);
    if (target === null) return { ok: true, recorded: false };
    const { status, file } = target;
    if (status === '' || file === '') return { ok: true, recorded: false };

    const episode = await this.deps.queue.findEpisodeByFile(file);
    if (episode === null) return { ok: true, recorded: false };

    const downloads = await this.deps.queue.listBySeriesWithContext(episode.seriesId);
    const match = findEpisodeDownload(downloads, episode.season, episode.number);
    if (match === null) return { ok: true, recorded: false };

    await this.deps.queue.recordTranslation({
      downloadId: match.item.id,
      status,
      reason: payload.reason ?? null,
      file,
      at: new Date().toISOString(),
    });
    return { ok: true, recorded: true };
  }

  /**
   * `POST /api/v1/queue/refresh` (T25.1): runs the hub's `download-progress-tick` activity now.
   *
   * The sampler is a hub activity, not a timer inside the api, so the button does not read the
   * download client — it asks the only component that owns the clock to take a sample this second.
   * The sample then travels the normal path (command → `download.progress` → the api's SSE relay),
   * which is why the screen updates without a second route. A hub that refuses or does not answer
   * in time is a `502 hub_unavailable`: the button must say it failed instead of pretending the
   * snapshot is fresh.
   */
  async refreshProgress(): Promise<{ requested: true }> {
    const base = this.deps.config.hubUrl.replace(/\/+$/, '');
    const url = `${base}/activities/${PROGRESS_TICK_SLUG}/run`;
    try {
      const response = await fetchWithTrace(url, {
        method: 'POST',
        signal: AbortSignal.timeout(PROGRESS_TICK_TIMEOUT_MS),
      });
      if (!response.ok) {
        this.logger.warn(`progress tick refused by the hub: HTTP ${response.status}`);
        throw new BadGatewayException({ error: 'hub_unavailable' });
      }
    } catch (error) {
      if (error instanceof BadGatewayException) throw error;
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`progress tick refused by the hub: ${message}`);
      throw new BadGatewayException({ error: 'hub_unavailable' });
    }
    return { requested: true };
  }

  /**
   * `download_id` when the payload carries one, otherwise the infohash (Transmission upper-case,
   * feeds lower-case — compared through `normaliseInfoHash`). The most recent match wins so a
   * re-grab of the same hash resolves the live item, not the historical one.
   */
  private async resolveDownload(payload: DownloadCompletedPayload): Promise<QueueItem | null> {
    if (payload === null || typeof payload !== 'object') return null;

    const downloadId = typeof payload.download_id === 'string' ? payload.download_id.trim() : '';
    if (downloadId !== '') return this.deps.queue.findById(downloadId);

    // The contracts example says `hash`; the transmission producer field map (`events.json`) emits
    // `info_hash`. Accept both so the same subscriber works against either producer shape.
    const hash = normaliseInfoHash(reportedHash(payload));
    if (hash === '') return null;

    // `list` is newest-first, so the first matching row is the live item, not the historical one.
    const items = await this.deps.queue.list();
    for (const candidate of items) {
      if (candidate.infoHash !== null && normaliseInfoHash(candidate.infoHash) === hash) {
        return candidate;
      }
    }
    return null;
  }
}
