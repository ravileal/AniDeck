import { useState } from 'react';
import type { ReactElement } from 'react';
import { IconButton, Item } from '@ravileal/ui';
import type { ItemGridLayout } from '@ravileal/ui';
import { Link } from 'react-router-dom';
import { titleInitials, titleMetaCardLabel } from '../../api/series';
import type { SeriesDTO } from '../../api/types';
import { BookmarkIcon, ClockIcon } from './icons';
import { PlayerModal } from './PlayerModal';
import type { PlaybackTarget } from './PlayerModal';
import { CardActionMenu } from './series-card/cardMenu';
import { SeriesEpisodeMenu } from './series-card/episodeMenu';
import { StatusTagView, airingCountdown, seriesStatusTag } from './series-card/status';

export {
  airingCountdown,
  episodePrefix,
  remainingLabel,
  seriesStatusTag,
} from './series-card/status';
export type { SeriesStatusTag } from './series-card/status';
export { episodeAvailability, episodePlaybackTarget } from './series-card/episodeAvailability';
export type { EpisodeAction, EpisodeNotice } from './series-card/episodeAvailability';
export { SeriesEpisodeMenu } from './series-card/episodeMenu';
export type { SeriesEpisodeMenuProps } from './series-card/episodeMenu';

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
 *
 * The three readings this card is made of live beside it: `series-card/status` (tag + countdown),
 * `series-card/cardMenu` (the action menu) and `series-card/episodeMenu` (the episode list, its two
 * verbs and the availability sentence). What is left here is the paint and the two card-local
 * dialogs. Every `data-*` hook, class and aria label is unchanged — the TV and the desktop screens
 * read them.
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
   * Called after one of the card's episode actions resolved (T49), so the page can re-read the
   * library — a download that just started changes nothing here yet, but the next read is what
   * keeps the card honest about the episode it just touched.
   */
  onLibraryChanged?: () => void;
  /**
   * `list` is the kit's horizontal row (`mediaPosition="start"`); anything else is the poster card,
   * because the gallery only varies between a grid of covers and a column of rows.
   */
  layout?: ItemGridLayout;
  /** Current time for the countdown, in epoch milliseconds. The page ticks it once a minute. */
  now?: number;
}

/**
 * The card's controls: the monitor marker, and — when the page wired a removal — the action menu
 * beside it.
 *
 * T44: the marker monitors, the menu acts. Both ride the same slot — the cover corner in the poster
 * card, the action slot in the row — so the pair is the same control group in both shapes. T49 adds
 * the episode list to the same menu: the two download verbs belong beside the removal, not behind a
 * screen the user has to find first.
 */
function CardControls({
  series,
  isList,
  onOpenMode,
  onRemove,
  onEpisodes,
}: {
  series: SeriesDTO;
  isList: boolean;
  onOpenMode: (series: SeriesDTO) => void;
  onRemove: ((series: SeriesDTO) => void) | undefined;
  onEpisodes: () => void;
}): ReactElement {
  const monitored = series.monitored;
  const variant = isList ? 'ghost' : 'glass';

  // One element for both shapes: same accessible name, same reported state, same glyph. Only the
  // surface differs — a glass button overlays a cover, a ghost one sits in a row's action slot.
  const marker = (
    <IconButton
      variant={variant}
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

  if (onRemove === undefined) return marker;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      {marker}
      <CardActionMenu
        series={series}
        onRemove={onRemove}
        onEpisodes={onEpisodes}
        variant={variant}
      />
    </span>
  );
}

/**
 * The card's meta line: the same label as every other surface, plus the countdown when there is one.
 *
 * The kit decorates a bare string meta (it splits on `·` and draws real dots); a node is passed
 * through as is, so the countdown travels beside the same label inside the same line.
 */
function cardMeta(series: SeriesDTO, now: number): string | ReactElement {
  const label = titleMetaCardLabel(series);
  const countdown = airingCountdown(series, now);
  // A **string** when there is nothing to count down to: the kit decorates a bare string by
  // splitting it on `·` and drawing real dots, and a node would lose them.
  if (countdown === null) return label;

  return (
    <>
      {label}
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
}

export function SeriesCard({
  series,
  onOpenMode,
  onRemove,
  onLibraryChanged,
  layout = 'grid',
  now = Date.now(),
}: SeriesCardProps): ReactElement {
  const isList = layout === 'list';
  /** Which dialog the card's menu opened; both are card-local, the page owns only the removal. */
  const [episodesOpen, setEpisodesOpen] = useState(false);
  const [playTarget, setPlayTarget] = useState<PlaybackTarget | null>(null);
  const statusTag = seriesStatusTag(series);

  const controls = (
    <CardControls
      series={series}
      isList={isList}
      onOpenMode={onOpenMode}
      onRemove={onRemove}
      onEpisodes={() => setEpisodesOpen(true)}
    />
  );

  return (
    <>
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
        subtitle={statusTag === null ? undefined : <StatusTagView tag={statusTag} />}
        meta={cardMeta(series, now)}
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

      {episodesOpen ? (
        <SeriesEpisodeMenu
          series={series}
          onClose={() => setEpisodesOpen(false)}
          {...(onLibraryChanged === undefined ? {} : { onLibraryChanged })}
          onPlay={setPlayTarget}
        />
      ) : null}

      <PlayerModal target={playTarget} onClose={() => setPlayTarget(null)} />
    </>
  );
}
