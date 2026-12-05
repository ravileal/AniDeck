import type { ReactElement } from 'react';
import type { QueueItemDTO } from '../../api/types';
import { TorrentHistoryModal } from './TorrentHistoryModal';

/**
 * The row's swap-history modal, extracted so `QueueRow` stays the composition of identity, verbs
 * and details: the chain of another torrent is not something the row itself knows.
 */
export interface QueueRowHistoryProps {
  item: QueueItemDTO;
  open: boolean;
  onClose: () => void;
}

export function QueueRowHistory({
  item,
  open,
  onClose,
}: QueueRowHistoryProps): ReactElement | null {
  if (!open) return null;
  return (
    <TorrentHistoryModal
      target={{
        queueItemId: item.id,
        seriesTitle: item.series.title,
        season: item.season,
        episodes: item.episodes,
      }}
      onClose={onClose}
    />
  );
}
