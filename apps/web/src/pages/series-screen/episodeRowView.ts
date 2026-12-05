import type { TransferVerdict } from '../../api/transfer';
import type { EpisodeDTO } from '../../api/types';
import { episodeCode, rowKey } from './rows';

/**
 * One episode row as the table feeds its three cells (T85, extracted from `episodeColumns.tsx`).
 *
 * The columns used to compute the same five facts — code, the row's key, the transfer, the share
 * and the disabled flags — once per cell, three times per row. The arithmetic lived in the column
 * builders, so a spec that wanted "what one row is" had to render the whole table or copy the
 * expressions. This function is that arithmetic, pure and named: the row's DTO goes in, the props
 * of the leading control, the status cell and the action cell come out.
 *
 * The rule it encodes is the one the page already followed: the busy mark belongs to one row, so a
 * sibling row is disabled while it is set, and the row holding it stays enabled to finish its write.
 */

export interface EpisodeLeadView {
  episode: EpisodeDTO;
  code: string;
  transfer: TransferVerdict | null;
  percent: number | null;
  /** Another row's write is in flight: this row's control waits. */
  disabled: boolean;
  /**
   * This row's own write is in flight. The leading control is a queue verb too (a waiting download
   * shows "Remover da fila" there), so it dies with the rest of the row while the request is
   * pending — `disabled` alone only silences the siblings.
   */
  busy: boolean;
}

export interface EpisodeStatusView {
  episode: EpisodeDTO;
  code: string;
  finished: boolean;
  transfer: TransferVerdict | null;
  /**
   * The row is mid-transition — its own write is in flight, or the season is being re-read — so the
   * status column prints no supporting legend and leaves the verb/ring as the whole message.
   */
  settling: boolean;
}

export interface EpisodeActionsView {
  episode: EpisodeDTO;
  code: string;
  finished: boolean;
  seriesTitle: string;
  disabled: boolean;
  busy: boolean;
  removing: boolean;
  armed: boolean;
  transfer: TransferVerdict | null;
}

export interface EpisodeRowView {
  /** `season:number` — the row's identity in the screen's per-row maps. */
  key: string;
  code: string;
  lead: EpisodeLeadView;
  status: EpisodeStatusView;
  actions: EpisodeActionsView;
}

export interface EpisodeRowViewInput {
  episode: EpisodeDTO;
  /** A film names its single row `Filme`, never `E01`. */
  movie: boolean;
  /** The series already ended: no row of it waits for the calendar (T27). */
  finished: boolean;
  /** Series title, so the player names what it opens. */
  seriesTitle: string;
  /** `season:number` of the row whose action is in flight, or `null`. */
  busyKey: string | null;
  removingKey: string | null;
  armedKey: string | null;
  /** The screen is re-reading the season: every row is between two states for that window. */
  reading: boolean;
  /** The client's own verdict for this row (`transferOf` via `buildTransferFor`). */
  transfer: TransferVerdict | null;
  /** The share the download button's border paints (`ringPercent`), never a guessed one. */
  percent: number | null;
}

export function episodeRowView(input: EpisodeRowViewInput): EpisodeRowView {
  const { episode } = input;
  const key = rowKey(episode);
  const code = episodeCode(episode, input.movie);
  const disabled = input.busyKey !== null && input.busyKey !== key;
  const busy = input.busyKey === key;
  return {
    key,
    code,
    lead: {
      episode,
      code,
      transfer: input.transfer,
      percent: input.percent,
      disabled,
      busy,
    },
    status: {
      episode,
      code,
      finished: input.finished,
      transfer: input.transfer,
      // A sibling's write does not settle this row; its own write and a season read do.
      settling: busy || input.reading,
    },
    actions: {
      episode,
      code,
      finished: input.finished,
      seriesTitle: input.seriesTitle,
      disabled,
      busy: input.busyKey === key,
      removing: input.removingKey === key,
      armed: input.armedKey === key,
      transfer: input.transfer,
    },
  };
}
