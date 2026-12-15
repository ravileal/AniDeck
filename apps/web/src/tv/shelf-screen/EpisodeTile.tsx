import { useState } from 'react';
import type { ReactElement } from 'react';
import { titleInitials } from '../../api/series';
import type { TvHomeCard } from './types';

/**
 * One card of «Lançando recentemente»: an **episode**, not a poster of the series.
 *
 * The card *is* the 16:9 still — the chip over its top-left corner and the text block over a scrim
 * at its bottom, the same composition as the band, shrunk to a card. It is the same ring stop as
 * every other card (`data-tv-card`, `data-focused`, `data-dimmed`), so the walk and the focus ring
 * need no second path; only the shape is different.
 */
export interface EpisodeTileProps {
  card: TvHomeCard;
  focused: boolean;
  /** The card shares the focused card's line: the row steps back so the ring reads. */
  dimmed?: boolean;
  register: (element: HTMLElement | null) => void;
  onActivate: () => void;
}

export function EpisodeTile({
  card,
  focused,
  dimmed = false,
  register,
  onActivate,
}: EpisodeTileProps): ReactElement {
  const label = [card.title, card.episode, card.meta, card.badge]
    .filter((part): part is string => part !== null && part !== '')
    .join(', ');
  // The still is the episode's own 16:9 frame; without one the series' wide art is the same shape.
  // Spec 53: a load error advances the same chain (still → wide → poster → initials) instead of
  // painting the browser's broken-image icon — a still 404s while its bytes are still downloading.
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const art =
    [card.still, card.wide, card.cover].find(
      (src): src is string => src !== null && !failed.has(src),
    ) ?? null;

  return (
    <div className="tv-tile-slot tv-episode-slot">
      <button
        type="button"
        className="tv-tile tv-episode-tile"
        data-tv-card
        data-card-id={card.id}
        data-kind={card.kind}
        data-focused={focused ? 'true' : 'false'}
        data-dimmed={dimmed ? 'true' : 'false'}
        tabIndex={-1}
        ref={register}
        onClick={onActivate}
        aria-label={label}
      >
        <span className="tv-tile-thumb tv-episode-still">
          {art === null ? (
            <span className="tv-tile-initials" aria-hidden="true">
              {titleInitials(card.title)}
            </span>
          ) : (
            <img
              src={art}
              alt=""
              loading="lazy"
              onError={() => {
                setFailed((prev) => new Set(prev).add(art));
              }}
            />
          )}
          <span className="tv-episode-scrim" aria-hidden="true" />
          {card.badge === null ? null : (
            <span className="tv-tile-badge" data-tone="neutral">
              {card.badge}
            </span>
          )}
          <span className="tv-episode-body">
            <span className="tv-episode-series">{card.title}</span>
            {card.episode === null ? null : (
              <span className="tv-tile-episode tv-episode-code">{card.episode}</span>
            )}
            {card.meta === '' ? null : <span className="tv-tile-meta">{card.meta}</span>}
          </span>
          {card.progress === null ? null : (
            <span
              className="tv-tile-progress"
              role="progressbar"
              aria-label="Progresso do episódio"
              aria-valuenow={card.progress}
              aria-valuemin={0}
              aria-valuemax={100}
              style={{ width: `${String(card.progress)}%` }}
            />
          )}
        </span>
      </button>
    </div>
  );
}
