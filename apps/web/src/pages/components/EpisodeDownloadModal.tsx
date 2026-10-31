import type { CSSProperties, ReactElement, ReactNode } from 'react';
import { Alert, CopyValue, ListRow, Modal, Section, Skeleton } from '@ravileal/ui';
import { queueStateLabel } from '../../api/queue';
import { fetchEpisodeDownload, formatBytes } from '../../api/releases';
import type { EpisodeDownloadDTO, EpisodeDTO } from '../../api/types';
import { useApi } from '../../state/useApi';

/**
 * `EpisodeDownloadModal` — the torrent behind one episode (task T9.17).
 *
 * The table's action button opens it for an episode that has something to show. It fetches
 * `GET /series/:id/episodes/:season/:number/download` only while it is open, renders the release
 * provenance with kit `Section`/`ListRow` rows (no bare table), and keeps the modal open on a 404
 * with a neutral explanation: closing is the only way back, and the table never reloads.
 */

export interface EpisodeDownloadModalProps {
  open: boolean;
  seriesId: number;
  episode: EpisodeDTO | null;
  /** `E03`, or `Filme` for a film row. Defaults to the episode number. */
  label?: string;
  onClose: () => void;
}

const ROW_STYLE: CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  justifyContent: 'space-between',
  gap: 16,
};

const LABEL_STYLE: CSSProperties = { color: 'var(--ui-text-3)', fontSize: 13 };

const VALUE_STYLE: CSSProperties = {
  textAlign: 'right',
  overflowWrap: 'anywhere',
  fontWeight: 500,
};

const row = (label: string, value: ReactNode, key: string): ReactElement => (
  <ListRow key={key} borderBottom>
    <div style={ROW_STYLE}>
      <span style={LABEL_STYLE}>{label}</span>
      <span style={VALUE_STYLE}>{value}</span>
    </div>
  </ListRow>
);

/** `dd/MM/yyyy HH:mm` in UTC: every timestamp the api sends is ISO-8601 UTC. */
export const formatDownloadTimestamp = (value: string | null): string => {
  if (value === null || value.trim() === '') return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  }).format(date);
};

/** `Sim · E01–E03` for a pack, `Não` otherwise. */
export const packLabel = (download: EpisodeDownloadDTO): string => {
  if (!download.pack) return 'Não';
  const ordered = [...new Set(download.episodes)].sort((left, right) => left - right);
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  if (first === undefined || last === undefined) return 'Sim';
  const pad = (value: number): string => `E${String(value).padStart(2, '0')}`;
  return `Sim · ${pad(first)}–${pad(last)}`;
};

export function EpisodeDownloadModal({
  open,
  seriesId,
  episode,
  label,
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
  const torrent = data?.torrent ?? null;

  return (
    <Modal
      open={open}
      title={`${code} · ${title}`}
      onClose={onClose}
      closeLabel="Fechar"
      maxWidth={640}
    >
      {loading && data === null ? (
        <div role="status" aria-label="Carregando download" style={{ display: 'grid', gap: 8 }}>
          <Skeleton width="100%" height={28} />
          <Skeleton width="100%" height={28} />
          <Skeleton width="100%" height={28} />
          <Skeleton width="100%" height={28} />
        </div>
      ) : error !== null ? (
        error.status === 404 ? (
          <Alert tone="neutral">Nenhum download registrado para este episódio</Alert>
        ) : (
          <Alert tone="danger" title="Não foi possível carregar o download">
            {error.message}
          </Alert>
        )
      ) : data !== null ? (
        <Section title="Detalhes do download">
          {row('Indexador', torrent?.indexer ?? '—', 'indexer')}
          {row('Título do release', torrent?.title ?? '—', 'title')}
          {row('Tamanho', torrent === null ? '—' : formatBytes(torrent.size), 'size')}
          {row('Seeders', torrent?.seeders ?? '—', 'seeders')}
          {row('Categoria', torrent?.category ?? '—', 'category')}
          {row('Publicado em', formatDownloadTimestamp(torrent?.publishedAt ?? null), 'published')}
          {row(
            'Infohash',
            torrent?.infoHash !== null && torrent?.infoHash !== undefined ? (
              <CopyValue
                value={torrent.infoHash}
                ariaLabel="Copiar infohash"
                style={{ fontFamily: 'monospace', fontSize: 12 }}
              >
                {torrent.infoHash}
              </CopyValue>
            ) : (
              '—'
            ),
            'infohash',
          )}
          {row('Adicionado em', formatDownloadTimestamp(data.createdAt), 'created')}
          {row('Estado', queueStateLabel(data.state), 'state')}
          {row('Pacote', packLabel(data), 'pack')}
          {data.file !== null ? row('Arquivo', data.file.path, 'file') : null}
          {data.file !== null
            ? row('Tamanho do arquivo', formatBytes(data.file.size), 'file-size')
            : null}
        </Section>
      ) : null}
    </Modal>
  );
}
