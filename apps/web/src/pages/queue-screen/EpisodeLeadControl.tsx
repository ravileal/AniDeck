import type { ReactElement } from 'react';
import { IconButton } from '@ravileal/ui';
import { isMoving, isWaitingInQueue } from '../../api/transfer';
import type { TransferVerdict } from '../../api/transfer';
import type { EpisodeDTO } from '../../api/types';
import { RemoveQueueIcon } from '../components/icons';
import { EpisodeDownloadButton } from './EpisodeDownloadButton';

/**
 * The leading control of one episode row: the release picker (`EpisodeDownloadButton`, whose border
 * carries a proven download's share, T85) in every ordinary state, and **remove from the queue** while
 * the client holds the episode in its download queue.
 *
 * The swap is the owner's rule: a waiting episode cannot ask for another release — it has one, and the
 * tracker is holding it — so the download control becomes the action that takes it out of the queue.
 * The button it replaces is the extracted one from the `states` lane, so the share ring and the
 * accessible name stay exactly as that lane drew them. A jumped row is a normal download again
 * (`jumpedAt` set) and gets the picker back.
 */
export interface EpisodeLeadControlProps {
  episode: EpisodeDTO;
  code: string;
  /** The client's own verdict for this episode's torrent (`transferOf`). */
  transfer: TransferVerdict | null;
  /** 0–100 of a proven transfer, for the download button's arc; `null` when nothing proves one. */
  percent: number | null;
  /** Another row's write is in flight: this control waits with the row. */
  disabled: boolean;
  /** This row's own write is in flight: the queue verb here dies like the row's other verbs. */
  busy?: boolean;
  onOpen: (episode: EpisodeDTO) => void;
  onRemoveFromQueue: (episode: EpisodeDTO) => void;
}

/** A download the client holds, has not started, and the user did not jump yet. */
const isWaitingDownload = (episode: EpisodeDTO, transfer: TransferVerdict | null): boolean =>
  episode.status === 'downloading' &&
  isWaitingInQueue(transfer) &&
  (episode.download?.jumpedAt ?? null) === null;

export function EpisodeLeadControl({
  episode,
  code,
  transfer,
  percent,
  disabled,
  busy = false,
  onOpen,
  onRemoveFromQueue,
}: EpisodeLeadControlProps): ReactElement {
  // The row's own write locks this control exactly like the sibling flag does: both branches below
  // are write verbs, so a press while one is in flight would be a second request for the same row.
  const locked = disabled || busy;
  if (!isWaitingDownload(episode, transfer)) {
    return (
      <EpisodeDownloadButton
        code={code}
        percent={percent}
        moving={isMoving(transfer)}
        disabled={locked}
        onOpen={() => onOpen(episode)}
      />
    );
  }

  const label = `Remover da fila de ${code}`;
  return (
    <IconButton
      size="sm"
      variant="ghost"
      aria-label={label}
      title={label}
      disabled={locked}
      onClick={(event) => {
        event.stopPropagation();
        onRemoveFromQueue(episode);
      }}
    >
      <RemoveQueueIcon />
    </IconButton>
  );
}
