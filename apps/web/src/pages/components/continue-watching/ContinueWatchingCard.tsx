import type { CSSProperties, ReactElement } from 'react';
import { Button, ProgressBar } from '@ravileal/ui';
import { titleInitials } from '../../../api/series';
import type { PlaybackTarget } from '../PlayerModal';
import { airingState, episodeLongLabel, episodeTimes, hasStarted, playedPercent } from './progress';
import type { ContinueWatchingEntry } from './progress';

/**
 * One poster card of "Continuar assistindo" (H3, reviewed against the mockup in H7).
 *
 * The card carries the weight of the shelf's first row: a poster big enough to recognise the show,
 * the episode spelled out (`Temporada 1 · Episódio 3`), the clock the player itself would print
 * (`12:52 de 24:29`) and the minutes left. The action follows the progress instead of being one
 * generic button: `Retomar` filled on an episode the viewer already started, `Começar` as the
 * outline (secondary) action on one parked at zero. Both open the same target — the player of
 * *that* episode, never the series page and never the first episode.
 *
 * Two more facts the mockup adds: a status dot before `em exibição`/`finalizado`, and a highlight —
 * accent border, one step lighter surface — that marks the list's first card, the entry to resume
 * next. The highlight is a position, never a status: it moves with the order of the shelf.
 */

export interface ContinueWatchingCardProps {
  entry: ContinueWatchingEntry;
  /** True for the list's first entry: the accent border and the lighter surface. */
  featured?: boolean;
  /** Opens the player of this card's episode. */
  onPlay: (target: PlaybackTarget) => void;
}

const cardStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  flex: '1 1 340px',
  minWidth: 300,
  maxWidth: 520,
  padding: 14,
  background: 'var(--surface)',
  border: '1px solid var(--ui-border)',
  borderRadius: 12,
};

/** Poster + words: the whole left half stays the plain "open the player" target it always was. */
const triggerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: 14,
  width: '100%',
  padding: 0,
  border: 'none',
  background: 'none',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
};

const coverStyle: CSSProperties = {
  width: 88,
  height: 132,
  borderRadius: 8,
  objectFit: 'cover',
  flexShrink: 0,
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

const bodyStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  minWidth: 0,
};

const titleStyle: CSSProperties = {
  display: '-webkit-box',
  overflow: 'hidden',
  color: 'var(--text)',
  fontSize: 16,
  fontWeight: 600,
  lineHeight: 1.25,
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
};

const episodeStyle: CSSProperties = {
  color: 'var(--muted)',
  fontSize: 12,
};

const footStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-end',
  justifyContent: 'space-between',
  gap: 14,
  minWidth: 0,
};

const progressStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  flex: 1,
  minWidth: 0,
};

const timesStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  justifyContent: 'space-between',
  gap: 10,
  color: 'var(--muted)',
  fontSize: 12,
  fontVariantNumeric: 'tabular-nums',
};

const remainingStyle: CSSProperties = {
  color: 'var(--text)',
  fontWeight: 600,
  whiteSpace: 'nowrap',
};

/** The first card's chrome: one accent border and one step up from `--surface`. */
const featuredCardStyle: CSSProperties = {
  ...cardStyle,
  background: 'var(--ui-surface-2)',
  border: '1px solid var(--accent)',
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

export function ContinueWatchingCard({
  entry,
  featured = false,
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

  const open = (): void =>
    onPlay({
      kind: 'episode',
      id: episodeId,
      title: `${series.titleRomaji} · ${label}`,
    });

  return (
    <li style={{ display: 'flex', minWidth: 0 }}>
      <article
        aria-label={`${series.titleRomaji} ${label}`}
        style={featured ? featuredCardStyle : cardStyle}
      >
        <button
          type="button"
          style={triggerStyle}
          aria-label={`Continuar assistindo ${series.titleRomaji} ${label}`}
          onClick={open}
        >
          {series.coverImage === null ? (
            <span aria-hidden="true" style={coverFallbackStyle}>
              {titleInitials(series.titleRomaji)}
            </span>
          ) : (
            <img src={series.coverImage} alt="" style={coverStyle} />
          )}
          <span style={bodyStyle}>
            <span style={titleStyle}>{series.titleRomaji}</span>
            <span style={episodeStyle}>{label}</span>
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
                {status === 'airing' ? 'em exibição' : 'finalizado'}
              </span>
            )}
          </span>
        </button>

        <div style={footStyle}>
          <div style={progressStyle}>
            <ProgressBar
              value={percent}
              max={100}
              size="sm"
              label={`Progresso de ${series.titleRomaji} ${label}`}
              valueText={`${percent}%`}
            />
            {times === null ? null : (
              <span style={timesStyle}>
                <span>{`${times.elapsed} de ${times.total}`}</span>
                <span style={remainingStyle}>{times.remaining}</span>
              </span>
            )}
          </div>

          <Button
            size="sm"
            variant={started ? 'primary' : 'secondary'}
            aria-label={`${ctaLabel} ${series.titleRomaji} ${label}`}
            onClick={open}
          >
            {ctaLabel}
          </Button>
        </div>
      </article>
    </li>
  );
}
