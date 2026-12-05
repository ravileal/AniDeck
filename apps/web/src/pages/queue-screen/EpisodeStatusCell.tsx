import type { ReactElement } from 'react';
import type { TransferVerdict } from '../../api/transfer';
import type { EpisodeDTO } from '../../api/types';
import { EpisodeStatusContent } from './EpisodeStatusContent';

/**
 * The status badge, plus the time left on an episode that has a file and is not watched yet (T45).
 *
 * The badge itself is `EpisodeStatusContent` — the T85 rule that a proven download has no badge is a
 * decision the cell does not have to carry. The progress line is invisible without a file, so
 * deleting the file turns the row back into a plain state instead of a resume-shaped promise.
 */

export interface EpisodeStatusCellProps {
  episode: EpisodeDTO;
  code: string;
  finished: boolean;
  /** The download client's own evidence for the covering torrent (`transferOf`). */
  transfer?: TransferVerdict | null;
  /** A write is in flight or the season is being re-read: only the verb/ring speaks. */
  settling?: boolean;
  onDetails: (episode: EpisodeDTO) => void;
}

export function EpisodeStatusCell({
  episode,
  code,
  finished,
  transfer = null,
  settling = false,
  onDetails,
}: EpisodeStatusCellProps): ReactElement {
  return (
    <EpisodeStatusContent
      episode={episode}
      code={code}
      finished={finished}
      transfer={transfer}
      settling={settling}
      onDetails={onDetails}
    />
  );
}
