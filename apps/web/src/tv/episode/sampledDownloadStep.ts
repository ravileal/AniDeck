import { ringPercent } from '../../api/transfer';
import type { TransferVerdict } from '../../api/transfer';

/** The two states an api row that still says `queued`/`preparing` may end in. */
export type QueuedTransferState =
  | {
      kind: 'downloading';
      percent: number;
      cancelable: true;
      playable: boolean;
      transfer: TransferVerdict;
    }
  | { kind: 'preparing'; note?: string; playable: boolean };

/**
 * The one decision a row in the api's "not started yet" phase can make.
 *
 * That phase is about handing the torrent over, not about bytes moving. It holds only while the
 * client has nothing to say: a sample the client proved is moving — or stalled at a known share —
 * outranks it and makes the row `downloading`. The percentage still comes from `ringPercent`, the
 * canonical source for the cancel corner's arc, so the state and the arc never disagree. Without a
 * share, the api's own sentence (or the card's default) stays the whole answer.
 */
export const sampledDownloadStep = (
  transfer: TransferVerdict | null | undefined,
  note: string | null | undefined,
  playable: boolean,
): QueuedTransferState => {
  const percent = ringPercent(transfer);
  if (percent !== null && transfer !== null && transfer !== undefined) {
    return { kind: 'downloading', percent, cancelable: true, playable, transfer };
  }
  const said = note?.trim();
  return said === undefined || said === ''
    ? { kind: 'preparing', playable }
    : { kind: 'preparing', note: said, playable };
};
