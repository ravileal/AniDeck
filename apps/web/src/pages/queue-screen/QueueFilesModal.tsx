import type { ReactElement } from 'react';
import {
  Alert,
  Button,
  EmptyState,
  ListCard,
  ListRow,
  Modal,
  Skeleton,
  Switch,
} from '@ravileal/ui';
import { torrentFileName } from '../../api/queue';
import { formatBytes } from '../../api/releases';
import type { QueueItemDTO, TorrentFileDTO } from '../../api/types';

/**
 * `Arquivos do torrent` (T9.20): the pack's file list with one switch per file and the one button
 * that publishes the selection. The four body states — loading, failed read, no file yet, list —
 * are exclusive, and "no file yet" is the honest answer from an api whose Transmission has not
 * reported the metadata.
 */

export interface QueueFilesModalProps {
  /** The row whose modal is open; `null` keeps the modal closed. */
  target: QueueItemDTO | null;
  files: TorrentFileDTO[] | null;
  loading: boolean;
  error: string | null;
  wanted: ReadonlySet<number>;
  applying: boolean;
  onToggle: (index: number, checked: boolean) => void;
  onApply: () => void;
  onClose: () => void;
}

const bodyStyle = { display: 'flex', flexDirection: 'column', gap: 12 } as const;
const footerStyle = { display: 'flex', justifyContent: 'flex-end', gap: 8 } as const;
const skeletonStyle = { display: 'grid', gap: 8 } as const;

function FilesBody({
  files,
  loading,
  error,
  wanted,
  onToggle,
}: Pick<
  QueueFilesModalProps,
  'files' | 'loading' | 'error' | 'wanted' | 'onToggle'
>): ReactElement | null {
  if (loading) {
    return (
      <div role="status" aria-label="Carregando arquivos" style={skeletonStyle}>
        {[0, 1, 2].map((row) => (
          <Skeleton key={row} width="100%" height={32} />
        ))}
      </div>
    );
  }
  if (error !== null) {
    return (
      <Alert tone="danger" title="Não foi possível carregar os arquivos">
        {error}
      </Alert>
    );
  }
  if (files === null) return null;
  if (files.length === 0) {
    return (
      <EmptyState
        title="Nenhum arquivo no torrent"
        description="O Transmission ainda não reportou os arquivos deste pacote."
      />
    );
  }
  return (
    <ListCard>
      {files.map((file) => (
        <ListRow key={file.index} borderBottom>
          <Switch
            checked={wanted.has(file.index)}
            onChange={(checked) => onToggle(file.index, checked)}
            label={`${torrentFileName(file.name)} · ${formatBytes(file.size)}`}
          />
        </ListRow>
      ))}
    </ListCard>
  );
}

export function QueueFilesModal(props: QueueFilesModalProps): ReactElement {
  const { target, files, applying, wanted, onApply, onClose } = props;
  return (
    <Modal open={target !== null} title="Arquivos do torrent" onClose={onClose}>
      <div style={bodyStyle}>
        <FilesBody
          files={files}
          loading={props.loading}
          error={props.error}
          wanted={wanted}
          onToggle={props.onToggle}
        />
        <div style={footerStyle}>
          <Button variant="secondary" size="sm" onClick={onClose}>
            Fechar
          </Button>
          <Button
            variant="primary"
            size="sm"
            loading={applying}
            disabled={applying || files === null || wanted.size === 0}
            onClick={onApply}
          >
            Aplicar seleção
          </Button>
        </div>
      </div>
    </Modal>
  );
}
