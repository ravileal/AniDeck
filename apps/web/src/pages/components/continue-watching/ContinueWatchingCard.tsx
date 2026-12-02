import type { CSSProperties, ReactElement } from 'react';
import { Button, ProgressBar } from '@ravileal/ui';
import { episodeLabel, titleInitials } from '../../../api/series';
import type { PlaybackTarget } from '../PlayerModal';
import { episodeTimes, hasStarted, playedPercent } from './progress';
import type { ContinueWatchingEntry } from './progress';

/**
 * One poster card of "Continuar assistindo" (H3).
 *
 * The card carries the weight of the shelf's first row: a poster big enough to recognise the show,
 * the episode as the app already names it (`T1 · EP03`), the clock the player itself would print
 * (`12:52 de 24:29`) and the minutes left. The action follows the progress instead of being one
 * generic button: `Retomar` filled on an episode the viewer already started, `Começar` as the
 * outline (secondary) action on one parked at zero. Both open the same target — the player of
 * *that* episode, never the series page and never the first episode.
 */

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

export interface ContinueWatchingCardProps {
  entry: ContinueWatchingEntry;
  /** Opens the player of this card's episode. */
  onPlay: (target: PlaybackTarget) => void;
}

export function ContinueWatchingCard({
  entry,
  onPlay,
}: ContinueWatchingCardProps): ReactElement | null {
  const { series, episode, progress } = entry;
  const episodeId = episode.id;
  if (episodeId === null) return null;

  const label = episodeLabel(episode);
  const percent = playedPercent(progress);
  const times = episodeTimes(progress);
  const started = hasStarted(entry);
  const ctaLabel = started ? 'Retomar' : 'Começar';

  const open = (): void =>
    onPlay({
      kind: 'episode',
      id: episodeId,
      title: `${series.titleRomaji} · ${label}`,
    });

  return (
    <li style={{ display: 'flex', minWidth: 0 }}>
      <article aria-label={`${series.titleRomaji} ${label}`} style={cardStyle}>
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
