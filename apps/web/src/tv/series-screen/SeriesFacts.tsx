import type { ReactElement } from 'react';
import { seriesMetaLine, seriesSynopsis } from '../seriesNavigation';
import type { TvSeriesDetail } from '../tvSeriesApi';
import type { SeriesPaint } from './screenData';

/**
 * The left column's facts (T37 F5, S2 pedido 7): eyebrow, title, the meta line, the next airing, the
 * genre chips and the score badge, and the synopsis.
 *
 * Every word here is data (`seriesMetaLine`, `nextEpisodeLabel`, `genreChips`, `scoreBadge`); the
 * component only decides *where* it sits. The genre list and the badge are read-only facts, so they
 * are plain list items and are never registered as ring cards.
 */
export interface SeriesFactsProps {
  /** The season on screen, or `null` while it is being read. */
  series: TvSeriesDetail | null;
  /** What the season derives for the paint (`seriesPaint`). */
  paint: SeriesPaint;
}

export function SeriesFacts({ series, paint }: SeriesFactsProps): ReactElement {
  const { eyebrow, title, nextEpisode, genres, score } = paint;
  return (
    <>
      <p className="tv-series-eyebrow">{eyebrow}</p>
      <h1 className="tv-series-title">{title}</h1>
      {series === null ? null : <p className="tv-series-meta">{seriesMetaLine(series)}</p>}
      {nextEpisode === null ? null : (
        <p className="tv-series-next" data-tv-next>
          {nextEpisode}
        </p>
      )}

      {series === null || (genres.length === 0 && score === null) ? null : (
        <div className="tv-series-facts" data-tv-facts>
          {genres.length === 0 ? null : (
            <ul className="tv-series-genres" aria-label="Gêneros" data-tv-genres>
              {genres.map((genre) => (
                <li className="tv-series-genre" key={genre} data-tv-genre>
                  {genre}
                </li>
              ))}
            </ul>
          )}
          {score === null ? null : (
            <span className="tv-series-score" data-tv-score aria-label={`Nota ${score}`}>
              {score}
            </span>
          )}
        </div>
      )}

      {series === null ? null : <p className="tv-series-synopsis">{seriesSynopsis(series)}</p>}
    </>
  );
}
