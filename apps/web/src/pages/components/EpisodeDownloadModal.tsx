import type { ReactElement } from 'react';
import { Alert, Modal, Skeleton } from '@ravileal/ui';
import { fetchEpisodeDownload } from '../../api/releases';
import type { TransferVerdict } from '../../api/transfer';
import type { EpisodeDownloadDTO, EpisodeDTO } from '../../api/types';
import { useApi } from '../../state/useApi';
import { DownloadDetails } from './download-modal/DownloadDetails';

/** The two pure helpers the modal's rows are made of, still exported here for the old callers. */
export { formatDownloadTimestamp, packLabel } from './download-modal/DownloadDetails';

/**
 * `EpisodeDownloadModal` — the torrent behind one episode (task T9.17).
 *
 * The table's action button opens it for an episode that has something to show. It fetches
 * `GET /series/:id/episodes/:season/:number/download` only while it is open, renders the release
 * provenance with kit `Section`/`ListRow` rows (no bare table), and keeps the modal open on a 404
 * with a neutral explanation: closing is the only way back, and the table never reloads.
 *
 * The rows themselves are `download-modal/DownloadDetails`; this file owns the read and the four
 * states around it (in flight, 404, failed, answered).
 */

export interface EpisodeDownloadModalProps {
  open: boolean;
  seriesId: number;
  episode: EpisodeDTO | null;
  /** `E03`, or `Filme` for a film row. Defaults to the episode number. */
  label?: string;
  /** The client's verdict for this episode's torrent, when the page already joined one. */
  transfer?: TransferVerdict | null;
  onClose: () => void;
}

/** The body: the two skeleton states, the two failure states, or the rows. */
function DownloadBody({
  loading,
  error,
  data,
  transfer,
}: {
  loading: boolean;
  error: { status: number; message: string } | null;
  data: EpisodeDownloadDTO | null;
  transfer: TransferVerdict | null;
}): ReactElement | null {
  if (loading && data === null) {
    return (
      <div role="status" aria-label="Carregando download" style={{ display: 'grid', gap: 8 }}>
        <Skeleton width="100%" height={28} />
        <Skeleton width="100%" height={28} />
        <Skeleton width="100%" height={28} />
        <Skeleton width="100%" height={28} />
      </div>
    );
  }
  if (error !== null && error.status === 404) {
    return <Alert tone="neutral">Nenhum download registrado para este episódio</Alert>;
  }
  if (error !== null) {
    return (
      <Alert tone="danger" title="Não foi possível carregar o download">
        {error.message}
      </Alert>
    );
  }
  return data === null ? null : <DownloadDetails download={data} transfer={transfer} />;
}

export function EpisodeDownloadModal({
  open,
  seriesId,
  episode,
  label,
  transfer = null,
  onClose,
}: EpisodeDownloadModalProps): ReactElement {
  const { data, error, loading } = useApi<EpisodeDownloadDTO | null>(
    (signal) =>
      !open || episode === null
        ? Promise.resolve(null)
        : fetchEpisodeDownload(seriesId, episode.season, episode.number, { signal }),
    [open, seriesId, episode?.season, episode?.number],
  );

  const code = label ?? (episode === null ? '' : `E${String(episode.number).padStart(2, '0')}`);
  const title = episode?.title ?? (episode === null ? '' : `Episódio ${episode.number}`);

  return (
    <Modal
      open={open}
      title={`${code} · ${title}`}
      onClose={onClose}
      closeLabel="Fechar"
      maxWidth={640}
    >
      <DownloadBody loading={loading} error={error} data={data} transfer={transfer} />
    </Modal>
  );
}
