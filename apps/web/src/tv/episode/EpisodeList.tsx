import type { ReactElement } from 'react';
import { EPISODE_ACTION_LEGEND } from '../seriesNavigation';
import type { TvFocus } from '../useTvFocus';
import { EpisodeCard } from './EpisodeCard';
import { episodeDisplay } from './display';
import type { EpisodePending } from './display';
import { EPISODE_ROW } from '../tvSeriesScreen';
import type { TvEpisodeRow } from './row';
import type { RowSubfocus } from './useRowSubfocus';

/**
 * The season, as the television paints it: the heading, the legend and one card per episode.
 *
 * A container, not a decision (plan §2: "lista + teclado/foco, sem regra de negócio"). Everything a
 * row *means* comes from `episodeRow`/`episodeDisplay`; everything it *grants* comes from
 * `actionsFor`; what the ring is doing comes from `useTvFocus` and `useRowSubfocus`. This file only
 * puts them on the row and hands the presses back to the screen — which is how the screen shrank to
 * the orchestration of the writes without losing a pixel of the approved paint (T83 §6).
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
  /** The row the removal owns — the write, the proof, the read and the window. */
  key: string | null;
  /** The row whose undo window is open. */
  undoKey: string | null;
  /** The row whose DELETE has not settled. */
  busyKey: string | null;
}

/** Every press the list can make, already bound to the screen's writes. */
export interface EpisodeListActions {
  activate: (row: TvEpisodeRow) => void;
  download: (row: TvEpisodeRow) => void;
  cancel: (row: TvEpisodeRow) => void;
  delete: (row: TvEpisodeRow) => void;
  undo: () => void;
  retry: (row: TvEpisodeRow) => void;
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
          const here = pending !== null && pending.key === row.key ? pending : null;
          /**
           * T70: the removal owns this card — the write, the proof, the read that paints the answer,
           * and the undo window that follows. One state, worn for its whole length.
           */
          const owned = removal.key === row.key;
          const undoing = removal.undoKey === row.key;
          const view = { active: owned, undoOpen: undoing, busy: removal.busyKey === row.key };
          /**
           * Everything the row paints, decided by `episodeDisplay` (T83 §6): the sentence, its tone,
           * the date of a future episode, the whole aria. A screen composes no copy.
           */
          const display = episodeDisplay(row, {
            pending: here,
            removal: owned ? view : null,
            confirming: subfocus.isConfirming(row.key),
          });
          return (
            <li
              key={row.key}
              className="tv-series-item-wrap"
              data-removing={owned ? 'true' : 'false'}
              data-undo={undoing ? 'true' : 'false'}
              aria-busy={owned ? 'true' : 'false'}
            >
              <EpisodeCard
                ref={stop === null ? undefined : ring.registerCard(EPISODE_ROW, stop)}
                state={row.card}
                display={display}
                seriesTitle={seriesTitle}
                focus={{
                  focused: stop !== null && ring.isFocused(EPISODE_ROW, stop),
                  subfocus: subfocus.verbOf(row, owned),
                  armed: armedKey === row.key,
                  confirming: subfocus.isConfirming(row.key),
                  pending: here?.phase ?? 'none',
                }}
                handlers={{
                  play: press(() => actions.activate(row)),
                  download: press(() => actions.download(row)),
                  cancel: press(() => actions.cancel(row)),
                  delete: press(() => actions.delete(row)),
                  undo: press(() => actions.undo()),
                  retry: press(() => actions.retry(row)),
                }}
                onPointerDown={
                  stop === null
                    ? undefined
                    : () => actions.focusAt({ row: EPISODE_ROW, index: stop })
                }
                onClick={
                  stop === null
                    ? undefined
                    : () => actions.activateAt({ row: EPISODE_ROW, index: stop })
                }
              />
            </li>
          );
        })}
      </ol>
    </section>
  );
}
