import { ToastProvider } from '@ravileal/ui';
import type { ReactElement } from 'react';
import type { TransferVerdict } from '../api/transfer';
import type { EpisodeDTO, EpisodeDownloadRefDTO, QueuePhase } from '../api/types';
import {
  EpisodeActionsCell,
  EpisodeLeadControl,
  EpisodeStatusCell,
} from '../pages/components/EpisodeRow';
import type { EpisodeActionsCellProps } from '../pages/queue-screen/EpisodeActionsCell';
import type { EpisodeActionsHandlers } from '../pages/queue-screen/EpisodeActionsCell';
import { episodeRowView } from '../pages/series-screen/episodeRowView';

/**
 * One episode row, rendered exactly as the series table renders it.
 *
 * The specs in this suite are about *the row*, not about a cell: the leading control, the status
 * badge and the action cell share one DTO and one transfer verdict, and half the defects this suite
 * pins are disagreements between them (a percent with a word beside it, a wait that still offers
 * play, an info button on a row that did not fail). Rendering the three cells as one `<tr>` is what
 * lets a spec say "the row does not show X anywhere" instead of "this cell happens not to".
 *
 * The view is derived by the page's own mapper (`episodeRowView`), so a change in how the page
 * assembles a row reaches every spec here instead of drifting under a hand-built prop list.
 */

/** A complete `EpisodeDownloadRefDTO`; `phase` is the one field a case usually moves. */
export const downloadRef = (
  overrides: Partial<EpisodeDownloadRefDTO> = {},
): EpisodeDownloadRefDTO => ({
  queueItemId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  state: 'published',
  infoHash: '0123456789abcdef0123456789abcdef01234567',
  phase: 'downloading',
  prepareError: null,
  lastError: null,
  jumpedAt: null,
  ...overrides,
});

/** The api's own answer for a ready-to-download episode. */
export const episodeFactory = (overrides: Partial<EpisodeDTO> = {}): EpisodeDTO => ({
  id: 101,
  seriesId: 7,
  season: 1,
  number: 2,
  title: null,
  airDate: '2026-06-03T00:00:00.000Z',
  monitored: true,
  hasFile: false,
  watched: false,
  progress: null,
  thumbUrl: null,
  aired: true,
  file: null,
  status: 'ready',
  download: null,
  pack: null,
  synthetic: false,
  playback: { state: 'no_file', reason: null },
  ...overrides,
});

/** A verdict the client proved: `moving` carries a share, the others do not. */
export const moving = (percent: number | null): TransferVerdict => ({ kind: 'moving', percent });
export const queued = (): TransferVerdict => ({ kind: 'queued', percent: null });
export const notStarted = (): TransferVerdict => ({ kind: 'not_started', percent: null });
export const arrived = (): TransferVerdict => ({ kind: 'arrived', percent: 100 });
export const absent = (): TransferVerdict => ({ kind: 'absent', percent: null });
export const undetermined = (): TransferVerdict => ({ kind: 'undetermined', percent: null });
export const settled = (): TransferVerdict => ({ kind: 'settled', percent: null });

/** The cell's own handler surface, plus the two the row's other cells own. */
export type RowHandlers = EpisodeActionsHandlers & {
  onDetails: (episode: EpisodeDTO) => void;
  onOpenOptions: (episode: EpisodeDTO) => void;
};

const noop = (): void => undefined;

export const noopHandlers = (): RowHandlers => ({
  onDetails: noop,
  onOpenOptions: noop,
  onRemoveFromQueue: noop,
  onGrab: noop,
  onCancel: noop,
  onRetry: noop,
  onDeleteFile: noop,
  onArmDelete: noop,
  onMonitor: noop,
  onWatched: noop,
  onRetryPrepare: noop,
  onJumpQueue: noop,
});

export interface EpisodeRowProps {
  episode: EpisodeDTO;
  transfer?: TransferVerdict | null;
  percent?: number | null;
  finished?: boolean;
  movie?: boolean;
  seriesTitle?: string;
  busyKey?: string | null;
  removingKey?: string | null;
  removedKey?: string | null;
  armedKey?: string | null;
  handlers?: Partial<RowHandlers>;
}

export interface EpisodeRowRender {
  episode: EpisodeDTO;
  handlers: RowHandlers;
  element: ReactElement;
}

export function episodeRow({
  episode,
  transfer = null,
  percent = null,
  finished = false,
  movie = false,
  seriesTitle = 'Yagate Kimi ni Naru',
  busyKey = null,
  removingKey = null,
  removedKey = null,
  armedKey = null,
  handlers,
}: EpisodeRowProps): EpisodeRowRender {
  const merged: RowHandlers = { ...noopHandlers(), ...handlers };
  const view = episodeRowView({
    episode,
    movie,
    finished,
    seriesTitle,
    busyKey,
    removingKey,
    removedKey,
    armedKey,
    transfer,
    percent,
  });
  const actions: EpisodeActionsCellProps = {
    ...view.actions,
    ...merged,
  };
  return {
    episode,
    handlers: merged,
    element: (
      <ToastProvider>
        <table>
          <tbody>
            <tr data-episode-row={view.code}>
              <td data-cell="lead">
                <EpisodeLeadControl
                  {...view.lead}
                  onOpen={merged.onOpenOptions}
                  onRemoveFromQueue={merged.onRemoveFromQueue}
                />
              </td>
              <td data-cell="status">
                <EpisodeStatusCell {...view.status} onDetails={merged.onDetails} />
              </td>
              <td data-cell="actions">
                <EpisodeActionsCell {...actions} />
              </td>
            </tr>
          </tbody>
        </table>
      </ToastProvider>
    ),
  };
}

/** The labels the row can print for a phase the client does not know. */
export const unknownPhase = 'paused-by-a-newer-api' as QueuePhase;
