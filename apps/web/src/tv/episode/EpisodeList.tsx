import type { ReactElement } from 'react';
import { EPISODE_ACTION_LEGEND } from '../seriesNavigation';
import type { TvFocus } from '../useTvFocus';
import { EPISODE_ROW } from '../tvSeriesScreen';
import type { TvEpisodeRow } from './row';
import type { RowSubfocus } from './useRowSubfocus';
import { EpisodeListItem } from './EpisodeListItem';
import { FailureDialogHost } from './FailureDialogHost';
import type { EpisodePending } from './display';

/**
 * The season, as the television paints it: the heading, the legend, one still per episode and the
 * failure dialog.
 *
 * A container, not a decision (plan §2: "lista + teclado/foco, sem regra de negócio"). Everything a
 * row *means* comes from `episodeRow`/`episodeDisplay`; everything it *grants* comes from
 * `actionsFor`; what the ring is doing comes from `useTvFocus` and `useRowSubfocus`. The still itself
 * is `EpisodeListItem` and the dialog's reason is `FailureDialogHost`'s — this file arranges them and
 * remembers which row asked for the dialog.
 */

export interface EpisodeListRing {
  /** Where a row sits in the ring, or `null` before the season lands. */
  stopOf: (key: string) => number | null;
  /** The ring's ref for the card at a stop (its own `registerCard`). */
  registerCard: (row: number, index: number) => (element: HTMLDivElement | null) => void;
  isFocused: (row: number, index: number) => boolean;
}

/** The removal the screen owns, by row key (T70). */
export interface EpisodeListRemoval {
  /** The row the removal owns — the write, the proof, the read and the notice. */
  key: string | null;
  /** The row whose removal notice is up. */
  noticeKey: string | null;
  /** The row whose DELETE has not settled. */
  busyKey: string | null;
}

/** Every press the list can make, already bound to the screen's writes. */
export interface EpisodeListActions {
  activate: (row: TvEpisodeRow) => void;
  download: (row: TvEpisodeRow) => void;
  cancel: (row: TvEpisodeRow) => void;
  delete: (row: TvEpisodeRow) => void;
  retry: (row: TvEpisodeRow) => void;
  /** The future episode's monitoring toggle (PATCH). */
  monitor: (row: TvEpisodeRow) => void;
  /** The pointer landed on a row: the ring follows it. */
  focusAt: (focus: TvFocus) => void;
  /** The pointer pressed a row: the ring follows it **and** the row is activated. */
  activateAt: (focus: TvFocus) => void;
}

export interface EpisodeListProps {
  rows: readonly TvEpisodeRow[];
  ring: EpisodeListRing;
  subfocus: RowSubfocus;
  removal: EpisodeListRemoval;
  /** The last press, or `null` when nothing is being done. */
  pending: (EpisodePending & { key: string }) | null;
  /** The row whose trash is armed for its second OK (T64). */
  armedKey: string | null;
  seriesTitle?: string;
  /** Wraps a press so the screen can claim the ring before acting (T83 §3). */
  press: (action: () => void) => () => void;
  actions: EpisodeListActions;
  /** The failed row whose dialog is open (T87) — screen state, because the ring's OK opens it too. */
  failureKey: string | null;
  onOpenFailure: (key: string) => void;
  onCloseFailure: () => void;
}

export function EpisodeList({
  rows,
  ring,
  subfocus,
  removal,
  pending,
  armedKey,
  seriesTitle,
  press,
  actions,
  failureKey,
  onOpenFailure,
  onCloseFailure,
}: EpisodeListProps): ReactElement {
  return (
    <section className="tv-series-episodes" aria-label="Episódios">
      <div className="tv-series-episodes-head">
        <h2 className="tv-series-episodes-heading">Episódios</h2>
        {/* The actions, in one line, the bullet doing the separating (S2, pedido 6). */}
        <p className="tv-series-legend" data-tv-legend>
          {EPISODE_ACTION_LEGEND}
        </p>
      </div>
      <ol className="tv-series-list" data-tv-shelf>
        {rows.map((row) => {
          const stop = ring.stopOf(row.key);
          const owned = removal.key === row.key;
          const index = stop ?? 0;
          return (
            <EpisodeListItem
              key={row.key}
              row={row}
              stop={stop}
              ring={{
                register: stop === null ? () => undefined : ring.registerCard(EPISODE_ROW, stop),
                isFocused: stop !== null && ring.isFocused(EPISODE_ROW, stop),
              }}
              subfocus={subfocus}
              pending={pending}
              removal={
                owned
                  ? {
                      active: true,
                      undoOpen: removal.noticeKey === row.key,
                      busy: removal.busyKey === row.key,
                    }
                  : null
              }
              armed={armedKey === row.key}
              seriesTitle={seriesTitle}
              press={press}
              handlers={{
                play: () => actions.activate(row),
                download: () => actions.download(row),
                cancel: () => actions.cancel(row),
                delete: () => actions.delete(row),
                retry: () => actions.retry(row),
                info: () => onOpenFailure(row.key),
                monitor: () => actions.monitor(row),
              }}
              onFocus={() => actions.focusAt({ row: EPISODE_ROW, index })}
              onActivate={() => actions.activateAt({ row: EPISODE_ROW, index })}
            />
          );
        })}
      </ol>
      <FailureDialogHost rows={rows} activeKey={failureKey} onClose={onCloseFailure} />
    </section>
  );
}
