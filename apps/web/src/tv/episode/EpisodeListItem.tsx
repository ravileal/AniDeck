import type { ReactElement, Ref } from 'react';
import { EpisodeCard } from './EpisodeCard';
import { episodeDisplay } from './display';
import type { EpisodePending } from './display';
import type { TvEpisodeRow } from './row';
import type { RowSubfocus } from './useRowSubfocus';

/**
 * One still of the season, as the list paints it: the `<li>` that owns the removal attributes and
 * the card inside it.
 *
 * It is a component of its own so `EpisodeList` stays a list — the head, the `<ol>` and the failure
 * dialog — instead of the place where the ring, the removal view and the display context are all
 * resolved inline for every row.
 */

export interface EpisodeListItemProps {
  row: TvEpisodeRow;
  /** The row's stop in the ring, or `null` before the season lands. */
  stop: number | null;
  /** The ring's three readings, already resolved by the screen. */
  ring: {
    register: Ref<HTMLDivElement>;
    isFocused: boolean;
  };
  subfocus: RowSubfocus;
  /** The last press, when it belongs to this row. */
  pending: (EpisodePending & { key: string }) | null;
  /** This row's removal view, or `null` when the removal owns another row. */
  removal: { active: boolean; undoOpen: boolean; busy: boolean } | null;
  armed: boolean;
  seriesTitle: string | undefined;
  press: (action: () => void) => () => void;
  handlers: {
    play: () => void;
    download: () => void;
    cancel: () => void;
    delete: () => void;
    retry: () => void;
    info: () => void;
    monitor: () => void;
  };
  onFocus: () => void;
  onActivate: () => void;
}

export function EpisodeListItem(props: EpisodeListItemProps): ReactElement {
  const { row, stop, ring, subfocus, pending, removal, armed, seriesTitle, press, handlers } =
    props;
  const owned = removal !== null;
  const here = pending !== null && pending.key === row.key ? pending : null;
  const display = episodeDisplay(row, {
    pending: here,
    removal,
    confirming: subfocus.isConfirming(row.key),
  });

  return (
    <li
      className="tv-series-item-wrap"
      data-removing={owned ? 'true' : 'false'}
      data-removal={removal?.undoOpen === true ? 'true' : 'false'}
      aria-busy={owned ? 'true' : 'false'}
    >
      <EpisodeCard
        ref={stop === null ? undefined : ring.register}
        state={row.card}
        display={display}
        seriesTitle={seriesTitle}
        focus={{
          focused: ring.isFocused,
          subfocus: subfocus.verbOf(row, owned),
          armed,
          confirming: subfocus.isConfirming(row.key),
          removing: owned,
          pending: here?.phase ?? 'none',
          pendingAction: here?.action ?? null,
        }}
        handlers={{
          play: press(handlers.play),
          download: press(handlers.download),
          cancel: press(handlers.cancel),
          delete: press(handlers.delete),
          retry: press(handlers.retry),
          info: press(handlers.info),
          monitor: press(handlers.monitor),
        }}
        onPointerDown={stop === null ? undefined : props.onFocus}
        onClick={stop === null ? undefined : props.onActivate}
      />
    </li>
  );
}
