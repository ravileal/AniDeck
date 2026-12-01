import type { SeriesRepository } from '../db/ports.js';
import type { Series } from '../db/types.js';
import type { AnimeMetadata } from '../metadata/index.js';

/**
 * The additive metadata write both paths perform on a payload AniList just answered: the banner and
 * the appearance columns (genres, studios, score, synopsis).
 *
 * One implementation because the rules are the rules: a `null` answer never clears a stored value
 * (an entry that lost its artwork is not a reason to erase what the TV screen is already painting),
 * the banner is written only when AniList answered one the row does not carry yet, and
 * `updateMetadata` is additive on its own — so the caller does not need a comparison of its own.
 *
 * The sweep (`AiringScanService`) and the on-demand refresh (`SeriesRefreshService`) differ in what
 * decides *which* series to visit and in what they report afterwards, never in what the write does;
 * a rule that lived in both files could drift in one of them.
 */
export async function applyAdditiveMetadata(
  repo: SeriesRepository,
  series: Series,
  media: AnimeMetadata,
): Promise<void> {
  if (media.bannerImage !== null && media.bannerImage !== (series.bannerImage ?? null)) {
    await repo.updateBannerImage(series.id, media.bannerImage);
  }

  await repo.updateMetadata(series.id, {
    genres: media.genres ?? [],
    studios: media.studios ?? [],
    averageScore: media.averageScore ?? null,
    description: media.description ?? null,
  });
}
