import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { SERIES_REPOSITORY } from '../db/nest.providers.js';
import type { SeriesRepository } from '../db/ports.js';
import type { Series } from '../db/types.js';
import {
  AniListRequestError,
  AniListResponseError,
  AniListUnavailableError,
} from '../metadata/index.js';
import type { AnimeMetadata } from '../metadata/index.js';
import { toSeriesDto } from './series.mapper.js';
import { isPendingAnilistId } from './series.identity.js';
import { applyAdditiveMetadata } from './series.metadata.js';
import { ANILIST_CLIENT } from './series.providers.js';
import type { AniListPort } from './series.providers.js';
import type {
  BackfillFailureDto,
  BackfilledSeriesDto,
  MetadataBackfillDto,
  RefreshedField,
  SeriesRefreshDto,
} from './series.refresh.dto.js';
import { REFRESHED_FIELDS } from './series.refresh.dto.js';
import { TRANSLATOR_CLIENT } from './series.translation.js';
import type { TranslatorPort } from './series.translation.js';

/**
 * The metadata refresh, on demand (per series) and in batch.
 *
 * Why this exists beside `AiringScanService`: the scan is a *scheduler*. It only ever visits
 * `RELEASING` series with a due episode, which is the right cost rule for airing state and the wrong
 * one for appearance data — a `FINISHED` show is never asked again, so its `banner_image` stays
 * `null` forever and the TV page falls back to the cover. The same two additive writes the scan
 * performs live here behind an explicit request instead of a clock, so an operator (or the screen's
 * "refresh" button) can bring one row — or the whole library — up to date.
 *
 * **Additive, always.** Every write goes through `updateBannerImage`/`updateMetadata`, which never
 * clear a stored value with a `null` or an empty answer: AniList losing a banner is not the tracker
 * learning the show has no artwork. That is also what makes both paths idempotent — a second run
 * writes nothing, and the answer says so (`changed: []`).
 *
 * **Rate limit.** There is no pacer here on purpose: `AniListClient` already spaces outbound calls
 * 700 ms apart, honours `X-RateLimit-*` and caches each id for 30 min. The batch loop is sequential
 * so one call is queued at a time, exactly like the airing sweep, and `limit` caps a run's requests.
 */

/** Default batch size: ten series is one page of the screen and ~7 s of paced AniList calls. */
export const DEFAULT_REFRESH_LIMIT = 10;

/** Hard cap of one batch run — 50 requests is still under a minute of pacing. */
export const MAX_REFRESH_LIMIT = 50;

/** The refreshable slice both `Series` and `SeriesDto` carry, so one reader serves either side. */
type RefreshableRow = Pick<
  Series,
  'bannerImage' | 'genres' | 'studios' | 'averageScore' | 'description' | 'descriptionPt'
>;

/** A refreshable field, read the same way on both sides of a write (`undefined` counts as null). */
const readField = (row: RefreshableRow, field: RefreshedField): unknown => row[field] ?? null;

/** Arrays compare by content (JSON: the only shapes here are `string[]`), everything else strictly. */
const sameValue = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

@Injectable()
export class SeriesRefreshService {
  private readonly logger = new Logger(SeriesRefreshService.name);

  constructor(
    @Inject(SERIES_REPOSITORY) private readonly seriesRepo: SeriesRepository,
    @Inject(ANILIST_CLIENT) private readonly aniList: AniListPort,
    @Optional()
    @Inject(TRANSLATOR_CLIENT)
    private readonly translator: TranslatorPort | null = null,
  ) {}

  /**
   * `POST /api/v1/series/:id/refresh` — refresh one tracked series from its `anilist_id`.
   *
   * 404 `not_found` for an unknown series id, 404 `anilist_not_found` when AniList no longer answers
   * that entry (the two "does not exist" cases are distinct, and only one of them is the caller's
   * fault), 503 `anilist_unavailable` when the API is down or rate-limiting. A refresh never
   * deletes: it can only add facts the row is missing.
   */
  async refresh(id: number): Promise<SeriesRefreshDto> {
    const series = await this.seriesRepo.findById(id);
    if (series === null) throw new NotFoundException({ error: 'not_found' });
    // An adopted row has a synthetic negative id and no AniList entry behind it: asking AniList for
    // it would spend a request on a number that cannot exist and answer a misleading 502.
    if (isPendingAnilistId(series.anilistId)) {
      throw new ConflictException({ error: 'metadata_pending' });
    }

    const media = await this.ask(series.anilistId);
    if (media === null) throw new NotFoundException({ error: 'anilist_not_found' });

    return this.apply(series, media);
  }

  /**
   * `POST /api/v1/series/refresh-metadata?limit=N` — the batch backfill.
   *
   * The work list comes from the repository (`banner_image IS NULL` or empty `genres`, **any**
   * `airing_status`), so a `FINISHED` show is included; the loop is sequential and per-series
   * failures are reported in `failed` instead of aborting the run, because one unreachable entry
   * must never cost the other nine their banner. `remaining` is re-counted after the writes, so a
   * caller can page through the library by calling the route again with the same limit.
   */
  async backfill(limit: number = DEFAULT_REFRESH_LIMIT): Promise<MetadataBackfillDto> {
    const applied = clampLimit(limit);
    const candidates = await this.seriesRepo.listNeedingMetadata(applied);

    const refreshed: BackfilledSeriesDto[] = [];
    const failed: BackfillFailureDto[] = [];
    let updated = 0;
    let unchanged = 0;

    for (const series of candidates) {
      let media: AnimeMetadata | null;
      try {
        media = await this.aniList.getById(series.anilistId);
      } catch (error) {
        this.logger.warn(
          `could not refresh series ${series.id} (anilist ${series.anilistId}): ${describe(error)}`,
        );
        failed.push({ seriesId: series.id, reason: 'metadata_unavailable' });
        continue;
      }
      if (media === null) {
        failed.push({ seriesId: series.id, reason: 'metadata_missing' });
        continue;
      }

      try {
        const result = await this.apply(series, media);
        if (result.changed.length === 0) {
          unchanged += 1;
        } else {
          updated += 1;
        }
        refreshed.push({ seriesId: series.id, changed: result.changed });
      } catch (error) {
        // A write failure (disk full, row deleted mid-run) is this series' problem alone.
        this.logger.error(`could not store metadata for series ${series.id}: ${describe(error)}`);
        failed.push({ seriesId: series.id, reason: 'write_failed' });
      }
    }

    return {
      scanned: candidates.length,
      updated,
      unchanged,
      remaining: await this.seriesRepo.countNeedingMetadata(),
      limit: applied,
      refreshed,
      failed,
    };
  }

  /**
   * The additive writes (shared with the airing sweep through `applyAdditiveMetadata`), then a
   * read-back that decides what actually changed.
   *
   * The diff is computed from the stored row before and after, never from the AniList payload: the
   * repository owns the "empty never clears" rule, so a field AniList answered but the row already
   * carried must not be reported as changed. That is what makes a second run answer `changed: []`.
   */
  private async apply(series: Series, media: AnimeMetadata): Promise<SeriesRefreshDto> {
    await applyAdditiveMetadata(this.seriesRepo, series, media);

    // T41: the pt-BR synopsis follows the original. Translation happens *after* the additive write,
    // against the text the row now stores, so a refresh that learned a new synopsis translates the
    // new one — not the payload's copy of it.
    const afterMetadata = await this.seriesRepo.findById(series.id);
    if (afterMetadata === null) throw new NotFoundException({ error: 'not_found' });
    await this.translateDescription(series, afterMetadata);

    const after = await this.seriesRepo.findById(series.id);
    if (after === null) throw new NotFoundException({ error: 'not_found' });

    const changed = REFRESHED_FIELDS.filter(
      (field) => !sameValue(readField(series, field), readField(after, field)),
    );
    const unchanged = REFRESHED_FIELDS.filter((field) => !changed.includes(field));

    return { series: toSeriesDto(after), changed: [...changed], unchanged: [...unchanged] };
  }

  /**
   * Produces (or clears) `description_pt` for the synopsis the row now carries (T41).
   *
   * Three facts decide it:
   *
   * - the original changed since the last run, or no translation exists yet → translate now;
   * - the original is unchanged and a translation exists → nothing to do, so a second refresh makes
   *   no translator call at all;
   * - translation failed after a change → the stale text is **cleared**, because serving the
   *   translation of a synopsis that no longer exists is worse than serving the original.
   *
   * Never throws: a translator that is down must not turn a metadata refresh into a 5xx.
   */
  private async translateDescription(previous: Series, current: Series): Promise<void> {
    const original = blankToNull(current.description);
    if (original === null) return;

    const changed = original !== blankToNull(previous.description);
    const existing = blankToNull(current.descriptionPt);
    if (!changed && existing !== null) return;

    let translated: string | null = null;
    if (this.translator !== null) {
      try {
        translated = await this.translator.translate(original);
      } catch (error) {
        this.logger.warn(`translator failed for series ${current.id}: ${describe(error)}`);
      }
    }
    if (blankToNull(translated) !== null) {
      await this.seriesRepo.updateDescriptionTranslation(current.id, {
        descriptionPt: translated,
        translatedAt: new Date().toISOString(),
      });
      return;
    }

    if (changed && existing !== null) {
      this.logger.warn(
        `could not translate the synopsis of series ${current.id}; clearing the previous text`,
      );
      await this.seriesRepo.updateDescriptionTranslation(current.id, {
        descriptionPt: null,
        translatedAt: null,
      });
    }
  }

  /**
   * One AniList lookup, with the client's failures turning into the HTTP answer the route promises.
   * Anything that is not a typed AniList failure is a bug and is rethrown untouched.
   */
  private async ask(anilistId: number): Promise<AnimeMetadata | null> {
    try {
      return await this.aniList.getById(anilistId);
    } catch (error) {
      if (
        error instanceof AniListUnavailableError ||
        error instanceof AniListRequestError ||
        error instanceof AniListResponseError
      ) {
        throw new ServiceUnavailableException({ error: 'anilist_unavailable' });
      }
      throw error;
    }
  }
}

/** `limit` is a positive integer, clamped to the batch cap; the controller rejects the rest. */
const clampLimit = (limit: number): number =>
  Math.min(Math.max(1, Math.trunc(limit)), MAX_REFRESH_LIMIT);

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** A blank string is "nothing stored" for the synopsis comparison, exactly like the column. */
const blankToNull = (value: string | null | undefined): string | null => {
  const text = value?.trim() ?? '';
  return text === '' ? null : text;
};
