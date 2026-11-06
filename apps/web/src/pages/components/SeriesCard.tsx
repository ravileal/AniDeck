import type { ReactElement } from 'react';
import { IconButton, Item } from '@ravileal/ui';
import type { ItemGridLayout } from '@ravileal/ui';
import { Link } from 'react-router-dom';
import type { SeriesDTO } from '../../api/types';
import { titleInitials, titleMetaCardLabel } from '../../api/series';
import { BookmarkIcon, ClockIcon } from './icons';

/**
 * One tracked series in the library (task T7.2, reworked by T26.4).
 *
 * The card is presentational: it renders the cover (initials when AniList has no image or the image
 * fails to load), the romaji title as the link to the detail screen, the one-line summary and the
 * mode marker. It is the kit's `Item` in two shapes.
 *
 * T26.4 turns the marker from a toggle into a door: `monitored` is one of five modes now (download
 * the backlog, download the rest, follow, add only, remove), so a boolean switch could only express
 * two of them and silently guessed the rest. The marker keeps `aria-pressed` — it still reports the
 * current state, which is what a screen reader needs before the dialog opens — but its click opens
 * the mode dialog instead of writing. The glyph states the same thing the state does: filled accent
 * bookmark while monitored, outline muted bookmark while not.
 *
 * In `grid` the marker rides the kit's `coverAction` slot (a sibling of the lead anchor, so the
 * cover and the title still navigate and the marker never does). In `list` the same `IconButton`
 * sits in the `actions` slot: a horizontal row has no cover corner to overlay, and keeping the same
 * control in both shapes is cheaper to learn than a switch that only exists in one of them.
 *
 * The airing countdown (T26.4) is a sibling of the meta line, not a rewrite of it: the label still
 * comes from `titleMetaCardLabel`, and the countdown is added only for a `RELEASING` series whose
 * `nextEpisodeAt` is in the future. `now` comes from the page, which owns the single 60 s ticker.
 */

export interface SeriesCardProps {
  series: SeriesDTO;
  /** Opens the mode dialog for this series; the page owns the open state and the write. */
  onOpenMode: (series: SeriesDTO) => void;
  /**
   * `list` is the kit's horizontal row (`mediaPosition="start"`); anything else is the poster card,
   * because the gallery only varies between a grid of covers and a column of rows.
   */
  layout?: ItemGridLayout;
  /** Current time for the countdown, in epoch milliseconds. The page ticks it once a minute. */
  now?: number;
}

/** `E07` for a known next episode, `Próximo` when AniList only knows the date. */
const episodePrefix = (number: number | null): string =>
  number === null ? 'Próximo' : `E${String(number).padStart(2, '0')}`;

/**
 * `E07 em 3d 4h 12min`, or `E07 agora` once the airing time passed, or `null` when there is nothing
 * to count down to. Pure so the text can be pinned in a test with a fixed clock; the page supplies
 * `now` from its single interval.
 *
 * Minutes are rounded (not floored) because the label answers "how long", and a countdown that
 * reads `4h 0min` for another 59 seconds is a small lie the rounding removes.
 */
export function airingCountdown(series: SeriesDTO, now: number): string | null {
  if ((series.airingStatus ?? null) !== 'RELEASING') return null;

  const at = series.nextEpisodeAt;
  if (typeof at !== 'string' || at === '') return null;

  const target = Date.parse(at);
  if (!Number.isFinite(target)) return null;

  const prefix = episodePrefix(series.nextEpisodeNumber ?? null);
  const remaining = target - now;
  if (remaining <= 0) return `${prefix} agora`;

  const minutes = Math.max(1, Math.round(remaining / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;

  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (days > 0 || hours > 0) parts.push(`${hours}h`);
  parts.push(`${mins}min`);

  return `${prefix} em ${parts.join(' ')}`;
}

export function SeriesCard({
  series,
  onOpenMode,
  layout = 'grid',
  now = Date.now(),
}: SeriesCardProps): ReactElement {
  const isList = layout === 'list';
  const monitored = series.monitored;

  // One element for both shapes: same accessible name, same reported state, same glyph. Only the
  // surface differs — a glass button overlays a cover, a ghost one sits in a row's action slot.
  const marker = (
    <IconButton
      variant={isList ? 'ghost' : 'glass'}
      size="sm"
      aria-pressed={monitored}
      aria-label={`Monitorar ${series.titleRomaji}`}
      title={monitored ? 'Baixar e acompanhar' : 'Sem monitoramento'}
      style={{ color: monitored ? 'var(--ui-accent)' : 'var(--ui-text-3)' }}
      onClick={() => onOpenMode(series)}
    >
      <BookmarkIcon filled={monitored} />
    </IconButton>
  );

  const countdown = airingCountdown(series, now);
  // The kit decorates a bare string meta (it splits on `·` and draws real dots); a node is passed
  // through as is, so the countdown travels beside the same label inside the same line.
  const meta =
    countdown === null ? (
      titleMetaCardLabel(series)
    ) : (
      <>
        {titleMetaCardLabel(series)}
        <span
          className="series-card-countdown"
          title={series.nextEpisodeAt ?? undefined}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            marginLeft: 8,
            color: 'var(--ui-blue)',
            fontWeight: 600,
            whiteSpace: 'nowrap',
          }}
        >
          <ClockIcon />
          {countdown}
        </span>
      </>
    );

  return (
    <Item
      media={{
        src: series.coverImage,
        initials: titleInitials(series.titleRomaji),
        alt: '',
      }}
      variant={isList ? 'surface' : 'poster'}
      mediaPosition={isList ? 'start' : 'top'}
      size={isList ? 'md' : undefined}
      title={series.titleRomaji}
      meta={meta}
      coverAction={isList ? undefined : marker}
      href={`/series/${series.id}`}
      renderLink={({ href, className, children }) => (
        <Link to={href} className={className}>
          {children}
        </Link>
      )}
      actions={isList ? marker : undefined}
      interactive
    />
  );
}
