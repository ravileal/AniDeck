/**
 * Queue event subscribers and the on-demand progress tick (T4.3, T25.1, T26.1).
 *
 * `complete` is the domain work of `POST /api/v1/events/download.completed`, `recordSubtitleStatus`
 * the domain work of `POST /api/v1/events/subtitle.status`, and `refreshProgress` the hub activity
 * behind the queue's refresh button. None of them is a state-machine read.
 */
import { BadGatewayException, Logger } from '@nestjs/common';
import { IMPORT_ELIGIBLE_STATES, normaliseInfoHash } from '@ravileal/anime-tracker-domain';
import type { QueueItem } from '../db/types.js';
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
import { fetchWithTrace } from '../common/trace-fetch.js';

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

export class QueueEventService {
  private readonly logger = new Logger(QueueEventService.name);

  constructor(private readonly deps: QueueEventDeps) {}

  /**
   * Domain work of `POST /api/v1/events/download.completed`.
   *
   * Never answers 4xx for a torrent that is not ours: an unknown download is a 200
   * `unknown_download`, otherwise the hub would retry forever. A repeated delivery of an item that
   * already imported is a no-op (`already_imported`) and must not call the importer again.
   *
   * A matching item walks `published|downloading → importing → imported`; an importer rejection or
   * throw leaves it `failed` with the importer's message in `lastError` (T6.2 also writes a
   * blocklist row there). `importing` is accepted so a hub retry after a crash can finish the job.
   * A `cancelled` item is not import-eligible, so its completion answers `not_eligible` and never
   * imports.
   */
  async complete(payload: DownloadCompletedPayload): Promise<CompletionOutcome> {
    const item = await this.resolveDownload(payload);
    if (item === null) return { ok: true, imported: false, reason: 'unknown_download' };

    const early = completionState(item);
    if (early !== null) return early;

    let current = item;
    if (current.state !== 'importing') {
      const importing = await this.deps.queue.transition(item.id, 'importing', { lastError: null });
      if (importing === null) return { ok: true, imported: false, reason: 'unknown_download' };
      current = importing;
    }

    try {
      const result = await this.deps.importer.import(current, payload);
      if (!result.imported) {
        await this.deps.queue.transition(item.id, 'failed', { lastError: IMPORT_FAILED });
        return { ok: true, imported: false, reason: 'import_failed' };
      }
      await this.deps.queue.transition(item.id, 'imported', { lastError: null });
      return { ok: true, imported: true };
    } catch (error) {
      const failure = toFailure(error);
      // A completion that fires before the payload is on disk (grab/watch race: the player or a
      // probe answers while the download client is still at 0%) is transient by contract — the
      // row goes back to `downloading` with the reason visible, and the watchdog/recovery
      // completes it again once the files actually land. Failing it here stranded the grab.
      if (failure.code === IMPORT_ERRORS.downloadDirMissing) {
        this.logger.warn(
          `import of download ${item.id} deferred: ${failure.code} (payload not on disk yet)`,
        );
        await this.deps.queue.transition(item.id, 'downloading', { lastError: failure.code });
        return { ok: true, imported: false, reason: 'download_dir_missing' };
      }
      this.logger.error(`import of download ${item.id} failed: ${failure.code}`);
      await this.deps.queue.transition(item.id, 'failed', {
        lastError: failure.code === '' ? IMPORT_FAILED : failure.code,
      });
      return { ok: true, imported: false, reason: 'import_failed' };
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
