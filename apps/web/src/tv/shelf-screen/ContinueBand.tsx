import type { ReactElement } from 'react';
import { titleInitials } from '../../api/series';
import type { TvHomeCard, TvHomeSection } from './types';

/**
 * The wide card of «Continuar assistindo»: the show's art across the whole usable width, with the
 * HUD printed *over* the art.
 *
 * One entry is on screen at a time — a viewer standing in front of the television asked for *the*
 * show they were watching, not a wall of half-finished ones. ←/→ are the pager (`onCycle`), ↑/↓
 * leave the card (`useShelfMoves`), and OK opens the series, the same destination the poster card of
 * this shelf opens. The two arrows are icon-only and sit on opposite edges of the banner, inside the
 * HUD; a remote never focuses them (`tabIndex -1`), because the card itself is the ring stop. Both
 * the arrows and the Stories dots exist only while there is more than one entry: a band with a
 * single show has nothing to page, and a one-dot pager is chrome that lies.
 *
 * The art is `card.wide` — the series' banner when it has one, the poster when it does not. The 2:3
 * `cover` stays the poster tile's art: a banner cropped into 2:3 is the «only the hair» bug.
 */
export interface ContinueBandProps {
  section: Pick<TvHomeSection, 'id' | 'title'>;
  /** The entry on screen, already clamped by the page. */
  card: TvHomeCard;
  /** Its place in the full list, 0-based, for the dots and the accessible counter. */
  index: number;
  /** How many entries the band holds — the dots' denominator. */
  count: number;
  focused: boolean;
  registerCard: (id: string) => (element: HTMLElement | null) => void;
  onActivate: () => void;
  onCycle: (direction: -1 | 1) => void;
}

const flag = (value: boolean): 'true' | 'false' => (value ? 'true' : 'false');

const labelOf = (card: TvHomeCard): string =>
  [card.title, card.episode, card.badge]
    .filter((part): part is string => part !== null && part !== '')
    .join(', ');

/** `S01E03 · faltam 4 min` — the code and the minutes, already formatted by the card builders. */
const episodeLine = (card: TvHomeCard): string =>
  [card.episode, card.badge].filter((part): part is string => part !== null).join(' · ');

/** The pager's icon: a chevron, never a caption. */
function Chevron({ direction }: { direction: -1 | 1 }): ReactElement {
  return (
    <svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true" focusable="false">
      <path
        d={direction < 0 ? 'M15 4 L7 12 L15 20' : 'M9 4 L17 12 L9 20'}
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ContinueBand(props: ContinueBandProps): ReactElement {
  const { section, card, index, count, focused, registerCard, onActivate, onCycle } = props;
  const art = card.wide ?? card.cover;

  return (
    <section
      className="tv-home-section tv-home-band"
      aria-label={section.title}
      id={`tv-section-${section.id}`}
      data-section={section.id}
    >
      <h2 className="tv-home-heading">{section.title}</h2>
      <div className="tv-home-band-row">
        <div
          className="tv-continue-card"
          role="button"
          tabIndex={-1}
          data-tv-card
          data-card-id={card.id}
          data-kind={card.kind}
          data-focused={flag(focused)}
          data-dimmed="false"
          aria-label={labelOf(card)}
          ref={registerCard(card.id)}
          onClick={onActivate}
        >
          <span className="tv-continue-art">
            {art === null ? (
              <span className="tv-tile-initials" aria-hidden="true">
                {titleInitials(card.title)}
              </span>
            ) : (
              <img src={art} alt="" loading="lazy" />
            )}
          </span>
          <span className="tv-continue-scrim" aria-hidden="true" />
          <span className="tv-continue-hud">
            <span className="tv-continue-eyebrow">{card.meta}</span>
            <span className="tv-continue-title">{card.title}</span>
            {card.episode === null ? null : (
              <span className="tv-continue-episode">{episodeLine(card)}</span>
            )}
            <span className="tv-continue-foot">
              {card.progress === null ? null : (
                <span
                  className="tv-continue-bar"
                  role="progressbar"
                  aria-label="Progresso do episódio"
                  aria-valuenow={card.progress}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <span
                    className="tv-continue-fill"
                    style={{ width: `${String(card.progress)}%` }}
                  />
                </span>
              )}
              {count <= 1 ? null : (
                <span
                  className="tv-continue-dots"
                  role="img"
                  aria-label={`Episódio ${String(index + 1)} de ${String(count)}`}
                  data-tv-band-dots
                >
                  {Array.from({ length: count }, (_, dot) => (
                    <span
                      className="tv-continue-dot"
                      key={dot}
                      data-tv-band-dot
                      data-active={flag(dot === index)}
                    />
                  ))}
                </span>
              )}
            </span>
          </span>
        </div>
        {count <= 1 ? null : (
          <>
            <button
              type="button"
              className="tv-continue-arrow"
              data-tv-band-step="prev"
              tabIndex={-1}
              aria-label="Episódio anterior"
              onClick={() => {
                onCycle(-1);
              }}
            >
              <Chevron direction={-1} />
            </button>
            <button
              type="button"
              className="tv-continue-arrow"
              data-tv-band-step="next"
              tabIndex={-1}
              aria-label="Próximo episódio"
              onClick={() => {
                onCycle(1);
              }}
            >
              <Chevron direction={1} />
            </button>
          </>
        )}
      </div>
    </section>
  );
}
