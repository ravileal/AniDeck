import type { ReactElement } from 'react';
import { titleInitials } from '../../api/series';
import type { TvHomeCard } from './types';

/**
 * One tile of a wall: the 2:3 poster, the title under it in at most two lines and — for the two live
 * sections — the episode code and the badge. OK opens the series; the tile carries no second verb.
 *
 * Presentational in the strict sense: no state, no fetch, no clock. Everything it paints is on the
 * card, so the three shelves and the search results are literally the same component.
 */
export interface TvHomeTileProps {
  card: TvHomeCard;
  focused: boolean;
  /**
   * The card shares the focused card's line but is not focused: the wall paints it at 0.72 so the
   * ring's row reads as one line instead of a grid of equal weights. Optional, so the tile can be
   * rendered alone without the wall's arithmetic.
   */
  dimmed?: boolean;
  register: (element: HTMLElement | null) => void;
  onActivate: () => void;
}

export function TvHomeTile({
  card,
  focused,
  dimmed = false,
  register,
  onActivate,
}: TvHomeTileProps): ReactElement {
  const label = [card.title, card.episode, card.meta, card.submeta ?? null, card.badge]
    .filter((part): part is string => part !== null && part !== '')
    .join(', ');

  return (
    <div className="tv-tile-slot">
      <button
        type="button"
        className="tv-tile"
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
        <span className="tv-tile-thumb">
          {card.cover === null ? (
            <span className="tv-tile-initials" aria-hidden="true">
              {titleInitials(card.title)}
            </span>
          ) : (
            <img src={card.cover} alt="" loading="lazy" />
          )}
          {card.progress === null ? null : (
            <span
              className="tv-tile-progress"
              role="progressbar"
              aria-label="Progresso do episódio"
              aria-valuenow={card.progress}
              aria-valuemin={0}
              aria-valuemax={100}
              style={{ width: `${card.progress}%` }}
            />
          )}
          {card.badge === null ? null : (
            <span className="tv-tile-badge" data-tone="neutral">
              {card.badge}
            </span>
          )}
        </span>
        <span className="tv-tile-title">{card.title}</span>
        {card.episode === null ? null : <span className="tv-tile-episode">{card.episode}</span>}
        {card.episode === null ? null : <span className="tv-tile-meta">{card.meta}</span>}
        {card.submeta === undefined || card.submeta === null || card.submeta === '' ? null : (
          <span className="tv-tile-submeta">{card.submeta}</span>
        )}
      </button>
    </div>
  );
}
