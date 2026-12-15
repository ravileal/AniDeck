import { useState } from 'react';
import type { ReactElement } from 'react';
import type { EpisodeDisplay } from '../../display';

/** The thumbnail (or its fallback box) and the watched bar under it. Owns only the broken-still fallback. */
export function EpisodeThumb({ display }: { display: EpisodeDisplay }): ReactElement {
  // Spec 53: a still the player cannot serve yet (404 while its bytes are still
  // downloading, or a local file gone since the list was read) must not paint the
  // browser's broken-image icon over the box — the numeric fallback takes its place.
  // Keyed by URL: a new still (reimport, new download cycle) is tried again.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const thumbUrl = display.thumbUrl;
  const broken = thumbUrl !== null && failedSrc === thumbUrl;

  return (
    <span className="tv-series-thumb">
      {thumbUrl === null || broken ? (
        <span className="tv-series-thumb-fallback" aria-hidden="true">
          {display.number}
        </span>
      ) : (
        <img
          className="tv-series-thumb-image"
          src={thumbUrl}
          alt=""
          loading="lazy"
          data-tv-thumb
          onError={() => {
            setFailedSrc(thumbUrl);
          }}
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
