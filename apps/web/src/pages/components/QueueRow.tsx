import { useState } from 'react';
import type { ReactElement } from 'react';
import { Card } from '@ravileal/ui';
import type { ImportMode, QueueItemDTO, TorrentProgressDTO } from '../../api/types';
import { QueueRowActionGroup } from '../queue-screen/QueueRowActionGroup';
import type { QueueRowHandlers } from '../queue-screen/QueueRowActionGroup';
import { QueueRowDetails } from '../queue-screen/QueueRowDetails';
import { QueueRowIdentity } from '../queue-screen/QueueRowIdentity';
import { deriveQueueRowState } from '../queue-screen/queueRowState';
import { columnStyle, lineStyle } from '../queue-screen/queueRowStyles';
import { TorrentHistoryModal } from './TorrentHistoryModal';

/**
 * One queue row (task T7.3, context in T9.12, live numbers in T24.1, read as one download in T26.2).
 *
 * The row reads top-down as the lifecycle of a single file, left to right as "what / which / how
 * much / what can I do". It no longer decides any of that: `queue-screen/queueRowState.ts` derives
 * the one state the row renders and `queue-screen/queueRowActions.ts` says which verbs that state
 * grants. This component is the composition — identity chips, verbs, details — and nothing more,
 * which is what took its cyclomatic complexity from 56 to a handful.
 *
 * A row whose torrent the client is carrying (`published`, or the legacy `downloading`) shows the
 * live sample of its torrent, joined by infohash; with no sample yet it shows an indeterminate bar
 * and `aguardando amostra`, so "no data" never looks like "0 %". Every other state renders no bar.
 *
 * Retry, Cancel, Pausar/Retomar and Apagar arquivos are rendered only while the state allows them:
 * a disabled button on a settled row is a button the user keeps pressing. Arquivos stays (disabled)
 * because the file list is information, not an action, and it disappears when the page does not
 * pass `onFiles`.
 */

export interface QueueRowProps {
  item: QueueItemDTO;
  busy?: boolean;
  onRetry: (item: QueueItemDTO) => void;
  onCancel: (item: QueueItemDTO) => void;
  /** `POST :id/jump`: moves a waiting row to the front of the client's queue. */
  onJump?: (item: QueueItemDTO) => void;
  /** `POST :id/cancel` under the queue's own word: removes a waiting row from the queue. */
  onRemoveQueue?: (item: QueueItemDTO) => void;
  /** Opens the pack-file modal; the button is absent when the page does not pass it (T9.20). */
  onFiles?: (item: QueueItemDTO) => void;
  /** `POST :id/pause` (T43); the action is absent when the page does not pass it. */
  onPause?: (item: QueueItemDTO) => void;
  /** `POST :id/resume` (T43); shown instead of pause while the row carries `pausedAt`. */
  onResume?: (item: QueueItemDTO) => void;
  /** `DELETE :id/file` (T43); absent when the page does not offer the payload cleanup. */
  onDeleteFiles?: (item: QueueItemDTO) => void;
  /** `IMPORT_MODE` from `GET /config`; `hardlink` hides the payload cleanup (T43). */
  importMode?: ImportMode;
  /**
   * The api answered `player_side_download` for this row (T43): the player's own client is
   * downloading it, so pausing Transmission would pause nothing. The pause button is hidden.
   */
  playerSide?: boolean;
  /** Live sample of this row's torrent, joined on `item.source.infoHash` (T24.1). */
  progress?: TorrentProgressDTO;
  /** Whether the page judged that sample stale or the upstream not live; paints the bar warning. */
  progressStale?: boolean;
}

export function QueueRow({
  item,
  busy = false,
  onRetry,
  onCancel,
  onJump,
  onRemoveQueue,
  onFiles,
  onPause,
  onResume,
  onDeleteFiles,
  importMode,
  playerSide = false,
  progress,
  progressStale = false,
}: QueueRowProps): ReactElement {
  const [historyOpen, setHistoryOpen] = useState(false);

  const row = deriveQueueRowState({
    item,
    progress,
    progressStale,
    offers: {
      files: onFiles !== undefined,
      pause: onPause !== undefined,
      resume: onResume !== undefined,
      deleteFiles: onDeleteFiles !== undefined,
      importMode,
      playerSide,
    },
  });

  const handlers: QueueRowHandlers = {
    onRetry,
    onCancel,
    onJump,
    onRemoveQueue,
    onFiles,
    onPause,
    onResume,
    onDeleteFiles,
    onOpenHistory: () => setHistoryOpen(true),
  };

  return (
    <Card padding="sm" className={item.state === 'swapped' ? 'queue-row--swapped' : undefined}>
      <div style={columnStyle}>
        <div style={lineStyle}>
          <QueueRowIdentity row={row} />
          <QueueRowActionGroup row={row} busy={busy} handlers={handlers} />
        </div>
        <QueueRowDetails row={row} />
      </div>

      {historyOpen && row.swapped ? (
        <TorrentHistoryModal
          target={{
            queueItemId: item.id,
            seriesTitle: item.series.title,
            season: item.season,
            episodes: item.episodes,
          }}
          onClose={() => setHistoryOpen(false)}
        />
      ) : null}
    </Card>
  );
}
