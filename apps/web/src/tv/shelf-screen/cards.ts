import { titleMetaCardLabel } from '../../api/series';
import type { AnimeMetadataDTO } from '../../api/types';
import type { TvEpisode, TvSeriesSummary } from '../tvSeriesApi';
import type { RecentHit } from './hits';
import { dayDistanceLabel, episodeCode, remainingLabel, watchedPercent } from './labels';
import type { TvHomeCard } from './types';

/**
 * One card per shelf, built from the series and one episode — no fetch, no state.
 *
 * The card is the unit the wall paints and the ring walks, so the difference between the three
 * shelves lives *here*, in the values, and nowhere in the render: «recent» carries the airdate as a
 * badge, «continue» the minutes left and a progress bar, «library» only the airing status.
 */

/** The fields every series card shares; the section decides the rest. */
const baseCard = (
  series: TvSeriesSummary,
): Pick<
  TvHomeCard,
  'id' | 'memoryId' | 'kind' | 'title' | 'cover' | 'href' | 'anilistId' | 'seriesId'
> => ({
  id: `series:${String(series.id)}`,
  memoryId: `series:${String(series.id)}`,
  kind: 'series',
  title: series.titleRomaji,
  // The poster, always: `bannerImage` is 16:9 art and the tile is 2:3 (see the file header).
  cover: series.coverImage,
  href: `/tv/series/${String(series.id)}`,
  anilistId: null,
  seriesId: series.id,
});

/**
 * The same card under the id of the section that holds it. The memory id is left alone: a viewer
 * who opened «Continuar assistindo» must come back to that series' first live card, not to a
 * section-qualified id that may have moved.
 */
export const sectionCard = (section: string, card: TvHomeCard): TvHomeCard => ({
  ...card,
  id: `${section}:${card.id}`,
});

const seriesMeta = (series: TvSeriesSummary): string =>
  titleMetaCardLabel({
    format: series.format,
    year: series.year,
    episodesTotal: series.episodesTotal,
  });

/** «Lançando recentemente»: the episode that aired (or will), with the distance to `now` as badge. */
export function recentCard(series: TvSeriesSummary, hit: RecentHit, now: number): TvHomeCard {
  return {
    ...baseCard(series),
    episode: episodeCode(hit.season, hit.number),
    meta: hit.episode?.title ?? seriesMeta(series),
    badge: dayDistanceLabel(hit.at, now),
    progress: null,
  };
}

/** «Continuar assistindo»: the episode whose minutes are left, and how much of it was watched. */
export function continueCard(series: TvSeriesSummary, episode: TvEpisode): TvHomeCard {
  const progress = episode.progress;
  return {
    ...baseCard(series),
    episode: episodeCode(episode.season, episode.number),
    meta: episode.title ?? seriesMeta(series),
    badge: progress === null ? null : remainingLabel(progress),
    progress: progress === null ? null : watchedPercent(progress),
  };
}

/** «Biblioteca»: every series, the poster and the series' own three facts. */
export function libraryCard(series: TvSeriesSummary): TvHomeCard {
  return {
    ...baseCard(series),
    episode: null,
    meta: seriesMeta(series),
    badge: series.airingStatus === 'RELEASING' ? 'em exibição' : null,
    progress: null,
  };
}

/**
 * One answer of the rail's search as a tile of the wall (T66 §2).
 *
 * The whole point of the correction: a viewer searching on a television is looking for a **cover**,
 * so an answer is not a text row under the field — it is the same `tv-tile` the library paints, at
 * the same size, in the same three tracks, and OK opens the TV preview. The card never writes the
 * shelf's focus memory: `series:4` is a library stop, and remembering `search:…` would send the way
 * back from a preview to the top of the library.
 */
export function resultCard(anime: AnimeMetadataDTO): TvHomeCard {
  return {
    id: `search:${String(anime.anilistId)}`,
    memoryId: `anilist:${String(anime.anilistId)}`,
    kind: 'result',
    title: anime.titleRomaji,
    episode: null,
    meta: titleMetaCardLabel({
      format: anime.format,
      year: anime.year,
      episodesTotal: anime.episodesTotal,
    }),
    badge: null,
    progress: null,
    cover: anime.coverImage,
    href: `/tv/anilist/${String(anime.anilistId)}`,
    anilistId: anime.anilistId,
    seriesId: null,
  };
}
