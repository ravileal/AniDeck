import type { CSSProperties, ReactElement } from 'react';
import { Button, ProgressBar } from '@ravileal/ui';
import { titleInitials } from '../../../api/series';
import type { PlaybackTarget } from '../PlayerModal';
import './ContinueWatchingCard.css';
import {
  airingState,
  compactRemaining,
  episodeLongLabel,
  episodeTimes,
  hasStarted,
  playedPercent,
} from './progress';
import type { ContinueWatchingEntry } from './progress';

/**
 * One card of "Continuar assistindo", sized like the approved mockup (H8).
 *
 * The card is a 144-tall band whose cover bleeds from its own left edge: 96 wide, the full height,
 * and clipped by the card's rounded corner instead of floating inside a padded box. Everything the
 * reader needs is stacked in the text column in the mockup's order — status (dot + word), title,
 * `Temporada 4 · Episódio 5`, the thin progress bar, and one closing row where the clock sits on the
 * left, the minutes left on the right and the action is the last thing on that same line.
 *
 * The action follows the progress instead of being one generic button: `Retomar` filled on an
 * episode the viewer already started, `Começar` as the outline (secondary) action on one parked at
 * zero. Both open the same target — the player of *that* episode, never the series page and never
 * the first episode. The title block is a button too, so the words open it as well.
 *
 * Two more facts the mockup adds: a status dot before `em exibição`/`finalizado`, and a highlight —
 * accent border, one step lighter surface — that marks the list's first card, the entry to resume
 * next. The highlight is a position, never a status: it moves with the order of the shelf.
 */

export interface ContinueWatchingCardProps {
  entry: ContinueWatchingEntry;
  /** True for the list's first entry: the accent border and the lighter surface. */
  featured?: boolean;
  /** This card's share of the row. The shelf hands 59 to its first card and 41 to the rest. */
  weight?: number;
  /** Opens the player of this card's episode. */
  onPlay: (target: PlaybackTarget) => void;
}

const cardStyle: CSSProperties = {
  display: 'flex',
  flex: 1,
  height: 144,
  minWidth: 0,
  overflow: 'hidden',
  background: 'var(--surface)',
  border: '1px solid var(--ui-border)',
  borderRadius: 12,
};

/** The first card's chrome: one accent border and one step up from `--surface`. */
const featuredCardStyle: CSSProperties = {
  ...cardStyle,
  background: 'var(--ui-surface-2)',
  border: '1px solid var(--accent)',
};

/** Full-bleed by construction: the card clips it, so no radius or margin of its own. */
const coverStyle: CSSProperties = {
  display: 'block',
  width: 96,
  height: '100%',
  flexShrink: 0,
  objectFit: 'cover',
  background: 'var(--ui-surface-2)',
};

const coverFallbackStyle: CSSProperties = {
  ...coverStyle,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: 'var(--muted)',
  fontSize: 22,
  fontWeight: 700,
};

/** The text column: the card's own padding lives here, never around the cover. */
const bodyStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  flex: 1,
  minWidth: 0,
  padding: '10px 14px 12px',
};

/** Title and status, clickable: the words open the player, as the cover's own row would. */
const triggerStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: 2,
  width: '100%',
  minWidth: 0,
  padding: 0,
  border: 'none',
  background: 'none',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
};

/** The dot + word that answers "is this still coming out?". */
const statusStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  color: 'var(--muted)',
  fontSize: 12,
};

const dotStyle: CSSProperties = {
  width: 6,
  height: 6,
  borderRadius: '50%',
  flexShrink: 0,
};

const titleStyle: CSSProperties = {
  display: '-webkit-box',
  overflow: 'hidden',
  color: 'var(--text)',
  fontSize: 14,
  fontWeight: 700,
  lineHeight: 1.2,
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
};

const episodeStyle: CSSProperties = {
  color: 'var(--muted)',
  fontSize: 12,
};

/** The progress block sits at the foot of the column, whatever the title above it did. */
const meterStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  marginTop: 'auto',
  minWidth: 0,
};

const footStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  minWidth: 0,
};

/**
 * The clock is data, so it never shrinks (T49 follow-up): it used to be the line's only flexible
 * item, and absorbed the whole deficit — 75.8 px of `0:07 de 24:29` cut to 10 px, painted `0.` No
 * ellipsis can rescue a clock, because a truncated number is a *wrong* number.
 */
const elapsedStyle: CSSProperties = {
  flexShrink: 0,
  color: 'var(--muted)',
  fontSize: 12,
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
};

/**
 * The minutes left: the one item on the line that may cede, because it is the only *derived* text
 * there (`0:07 de 24:29` already implies the 25 minutes). `minWidth: 0` is what lets a flex item go
 * under its own text width; the ellipsis keeps whatever survives readable. The measured steps that
 * decide which wording is painted live in `ContinueWatchingCard.css`.
 */
const remainingStyle: CSSProperties = {
  flex: '0 1 auto',
  minWidth: 0,
  overflow: 'hidden',
  color: 'var(--text)',
  fontSize: 12,
  fontWeight: 600,
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  marginLeft: 'auto',
};

export function ContinueWatchingCard({
  entry,
  featured = false,
  weight = 41,
  onPlay,
}: ContinueWatchingCardProps): ReactElement | null {
  const { series, episode, progress } = entry;
  const episodeId = episode.id;
  if (episodeId === null) return null;

  const label = episodeLongLabel(episode);
  const percent = playedPercent(progress);
  const times = episodeTimes(progress);
  const started = hasStarted(entry);
  const status = airingState(series);
  const ctaLabel = started ? 'Retomar' : 'Começar';
  const statusWord = status === 'airing' ? 'em exibição' : 'finalizado';

  const open = (): void =>
    onPlay({
      kind: 'episode',
      id: episodeId,
      title: `${series.titleRomaji} · ${label}`,
    });

  return (
    <li style={{ display: 'flex', flex: `${weight} 1 0`, minWidth: 0 }}>
      <article
        aria-label={`${series.titleRomaji} ${label}`}
        className="cw-card"
        style={featured ? featuredCardStyle : cardStyle}
      >
        {series.coverImage === null ? (
          <span aria-hidden="true" data-testid="continue-cover" style={coverFallbackStyle}>
            {titleInitials(series.titleRomaji)}
          </span>
        ) : (
          <img src={series.coverImage} alt="" data-testid="continue-cover" style={coverStyle} />
        )}

        <div style={bodyStyle}>
          <button
            type="button"
            style={triggerStyle}
            aria-label={`Continuar assistindo ${series.titleRomaji} ${label}`}
            onClick={open}
          >
            {status === null ? null : (
              <span style={statusStyle}>
                <span
                  aria-hidden="true"
                  data-testid="continue-status-dot"
                  style={{
                    ...dotStyle,
                    background: status === 'airing' ? 'var(--accent)' : 'var(--muted)',
                  }}
                />
                {statusWord}
              </span>
            )}
            <span style={titleStyle}>{series.titleRomaji}</span>
            <span style={episodeStyle}>{label}</span>
          </button>

          <div style={meterStyle}>
            <ProgressBar
              value={percent}
              max={100}
              size="sm"
              label={`Progresso de ${series.titleRomaji} ${label}`}
              valueText={`${percent}%`}
            />
            <div style={footStyle} data-testid="continue-foot">
              {times === null ? null : (
                <span style={elapsedStyle} data-testid="continue-elapsed">
                  <span className="cw-clock-full">{`${times.elapsed} de ${times.total}`}</span>
                  <span className="cw-clock-compact">{times.elapsed}</span>
                </span>
              )}
              {times === null ? null : (
                <span style={remainingStyle} className="cw-remaining">
                  <span className="cw-remaining-full">{times.remaining}</span>
                  <span className="cw-remaining-compact">{compactRemaining(times.remaining)}</span>
                </span>
              )}
              <Button
                size="sm"
                variant={started ? 'primary' : 'secondary'}
                aria-label={`${ctaLabel} ${series.titleRomaji} ${label}`}
                onClick={open}
              >
                {ctaLabel}
              </Button>
            </div>
          </div>
        </div>
      </article>
    </li>
  );
}
