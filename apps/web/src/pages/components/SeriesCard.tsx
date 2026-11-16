import { useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { IconButton, Item } from '@ravileal/ui';
import type { ItemGridLayout } from '@ravileal/ui';
import { Link } from 'react-router-dom';
import type { SeriesDTO } from '../../api/types';
import { titleInitials, titleMetaCardLabel } from '../../api/series';
import { BookmarkIcon, ClockIcon, TrashIcon } from './icons';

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
 *
 * T44 finishes the separation the marker started: the marker states (and opens) the monitoring
 * mode, while every *other* verb lives in the card's action menu beside it. Removing a series from
 * the library used to be one row inside the marker's dialog — behind a control labelled
 * "Monitorar" — and on a poster card that is the difference between a user finding the verb and
 * never suspecting it exists.
 */

export interface SeriesCardProps {
  series: SeriesDTO;
  /** Opens the mode dialog for this series; the page owns the open state and the write. */
  onOpenMode: (series: SeriesDTO) => void;
  /**
   * Opens the removal flow for this series (T44). The card only reports the choice; the page owns
   * the dialog (with its "and the files?" decision) and the write, exactly as it does for the mode
   * marker. A card rendered without it keeps the marker and no menu: an action menu with nothing
   * behind it would be a dead control.
   */
  onRemove?: (series: SeriesDTO) => void;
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
 * The action menu's glyph: three dots, the shape every gallery uses for "the card's other verbs".
 * The stroke matches `./icons`; the glyph lives here because T44's lane owns this file only.
 */
function MoreIcon(): ReactElement {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="5" cy="12" r="1.9" />
      <circle cx="12" cy="12" r="1.9" />
      <circle cx="19" cy="12" r="1.9" />
    </svg>
  );
}

/**
 * The card's explicit action menu (T44).
 *
 * This is the fix for the measured complaint: removal used to live *behind the monitor marker*, a
 * control whose label ("Monitorar …") announced the opposite of what its dialog also did. The marker
 * stays the monitor switch; the destructive verb moves into its own menu, whose accessible name
 * says whose actions it holds.
 *
 * A menu and not a bare button because the card will keep gaining verbs (this lane adds only the
 * removal, and a second button on a 32px cover corner has no room left). The kit ships a `Menu`, but
 * its trigger is a bordered text pill with a caret — too wide for the corner and for the row's
 * action slot — so the trigger here is the same `IconButton` the marker uses and the list is the
 * minimum a menu needs: `role="menu"`, `role="menuitem"`, Escape and a click outside to close. The
 * list closes before it hands the series to the page, so no dialog ever opens under an open menu.
 */
function CardActionMenu({
  series,
  onRemove,
  variant,
}: {
  series: SeriesDTO;
  onRemove: (series: SeriesDTO) => void;
  variant: 'glass' | 'ghost';
}): ReactElement {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const firstItem = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    // The menu opens under the trigger's own focus, so a keyboard user is already one Enter from
    // the verb; a pointer user keeps the click where they aimed it.
    firstItem.current?.focus();
    const onPointerDown = (event: MouseEvent): void => {
      if (root.current !== null && root.current.contains(event.target as Node)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const label = `Ações de ${series.titleRomaji}`;

  return (
    <span ref={root} style={{ position: 'relative', display: 'inline-flex' }}>
      <IconButton
        ref={trigger}
        variant={variant}
        size="sm"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title="Mais ações"
        onClick={() => setOpen((current) => !current)}
      >
        <MoreIcon />
      </IconButton>

      {open ? (
        <div
          role="menu"
          aria-label={label}
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            right: 0,
            zIndex: 30,
            display: 'flex',
            flexDirection: 'column',
            minWidth: 210,
            padding: 4,
            background: 'var(--ui-surface)',
            border: '1px solid var(--ui-border)',
            borderRadius: 10,
            boxShadow: 'var(--ui-shadow)',
          }}
        >
          <button
            ref={firstItem}
            type="button"
            role="menuitem"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              width: '100%',
              padding: '8px 10px',
              border: 'none',
              borderRadius: 7,
              background: 'none',
              color: 'var(--ui-red)',
              font: 'inherit',
              fontSize: 13,
              textAlign: 'left',
              cursor: 'pointer',
            }}
            onClick={() => {
              setOpen(false);
              onRemove(series);
            }}
          >
            <TrashIcon />
            Remover da biblioteca
          </button>
        </div>
      ) : null}
    </span>
  );
}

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
  onRemove,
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

  // T44: the marker monitors, the menu acts. Both ride the same slot — the cover corner in the
  // poster card, the action slot in the row — so the pair is the same control group in both shapes.
  const controls =
    onRemove === undefined ? (
      marker
    ) : (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        {marker}
        <CardActionMenu series={series} onRemove={onRemove} variant={isList ? 'ghost' : 'glass'} />
      </span>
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
      coverAction={isList ? undefined : controls}
      href={`/series/${series.id}`}
      renderLink={({ href, className, children }) => (
        <Link to={href} className={className}>
          {children}
        </Link>
      )}
      actions={isList ? controls : undefined}
      interactive
    />
  );
}
