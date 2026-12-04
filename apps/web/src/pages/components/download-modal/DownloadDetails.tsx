import type { CSSProperties, ReactElement, ReactNode } from 'react';
import { CopyValue, ListRow, Section } from '@ravileal/ui';
import { queueStateLabel } from '../../../api/queue';
import { transferBadge } from '../../../api/transfer';
import type { TransferVerdict } from '../../../api/transfer';
import { formatBytes } from '../../../api/releases';
import type { EpisodeDownloadDTO } from '../../../api/types';

/**
 * The provenance of one episode's torrent (T9.17), as kit rows.
 *
 * Presentational: the modal owns the read and the four states around it; this file owns what a
 * `EpisodeDownloadDTO` says and in which order. No bare table — each fact is a `ListRow` with a
 * label and a value, so a narrow screen wraps instead of scrolling sideways.
 */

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

/** The `—` every absent fact wears: an empty cell is not a claim, and a dash says so. */
const text = <T extends string | number>(value: T | null | undefined): T | '—' => value ?? '—';

/** The api's infohash, copyable — the one field a user actually pastes somewhere else. */
function InfoHash({ value }: { value: string | undefined }): ReactElement {
  if (value === undefined) return <>—</>;
  return (
    <CopyValue
      value={value}
      ariaLabel="Copiar infohash"
      style={{ fontFamily: 'monospace', fontSize: 12 }}
    >
      {value}
    </CopyValue>
  );
}

/** The torrent's own line of facts, in the order the reviewed table read them. */
const torrentRows = (download: EpisodeDownloadDTO): ReactElement[] => {
  const torrent = download.torrent;
  return [
    row('Indexador', text(torrent?.indexer), 'indexer'),
    row('Título do release', text(torrent?.title), 'title'),
    row('Tamanho', torrent === null ? '—' : formatBytes(torrent.size), 'size'),
    row('Seeders', text(torrent?.seeders), 'seeders'),
    row('Categoria', text(torrent?.category), 'category'),
    row('Publicado em', formatDownloadTimestamp(torrent?.publishedAt ?? null), 'published'),
    row('Infohash', <InfoHash value={torrent?.infoHash ?? undefined} />, 'infohash'),
  ];
};

/**
 * The queue's own facts: when it was added, where it stands, and the file it became.
 *
 * `Estado` is the client's verdict when the screen has one (a `published` row whose torrent is not
 * in the client is not "Baixando"), else the api's own word for the state.
 */
const queueRows = (
  download: EpisodeDownloadDTO,
  transfer: TransferVerdict | null,
): Array<ReactElement | null> => [
  row('Adicionado em', formatDownloadTimestamp(download.createdAt), 'created'),
  row('Estado', transferBadge(transfer) ?? queueStateLabel(download.state), 'state'),
  row('Pacote', packLabel(download), 'pack'),
  download.file === null ? null : row('Arquivo', download.file.path, 'file'),
  download.file === null
    ? null
    : row('Tamanho do arquivo', formatBytes(download.file.size), 'file-size'),
];

export function DownloadDetails({
  download,
  transfer = null,
}: {
  download: EpisodeDownloadDTO;
  /** The client's own evidence for this torrent, when the screen subscribed to it. */
  transfer?: TransferVerdict | null;
}): ReactElement {
  return (
    <Section title="Detalhes do download">
      {torrentRows(download)}
      {queueRows(download, transfer)}
    </Section>
  );
}
