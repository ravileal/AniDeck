import type { ReactElement } from 'react';
import type { EpisodeDisplay } from '../../display';

/** The thumbnail (or its fallback box) and the watched bar under it. Painter only. */
export function EpisodeThumb({ display }: { display: EpisodeDisplay }): ReactElement {
  return (
    <span className="tv-series-thumb">
      {display.thumbUrl === null ? (
        <span className="tv-series-thumb-fallback" aria-hidden="true">
          {display.number}
        </span>
      ) : (
        <img
          className="tv-series-thumb-image"
          src={display.thumbUrl}
          alt=""
          loading="lazy"
          data-tv-thumb
        />
      )}
      {display.progressPercent === null ? null : (
        <span
          className="tv-series-thumb-bar"
          style={{ width: `${display.progressPercent}%` }}
          data-tv-progress
        />
      )}
    </span>
  );
}
