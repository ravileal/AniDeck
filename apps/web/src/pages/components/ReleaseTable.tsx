import { useCallback, useState } from 'react';
import type { CSSProperties, ReactElement } from 'react';
import { Alert, Badge, Button, ConfirmModal, DataTable } from '@ravileal/ui';
import type { DataTableColumn } from '@ravileal/ui';
import type { ApiError } from '../../api/client';
import {
  formatBytes,
  groupLabel,
  isGrabbable,
  rejectedReasonLabel,
  resolutionLabel,
  scoreLabel,
  subsLabel,
  verdictLabel,
  verdictTone,
} from '../../api/releases';
import type { ReleaseDTO } from '../../api/types';
import { useGrabRelease } from './useGrabRelease';

/**
 * Release table for one series/season/episode (task T7.3).
 *
 * The row order is the API's order — never re-sorted here. Rejected rows stay in the table on
 * purpose: the user explicitly wants to see *why* a release lost, so the `rejectedReason` is
 * rendered under the title and the whole row is muted instead of hidden.
 *
 * The grab pipeline lives in `useGrabRelease` (T19.2) so the episode row and the options modal get
 * the same toast and 409 handling; this component keeps the table-local `Alert` and confirmation.
 *
 * T9.19: an episode that already has an imported file is never replaced silently — `Baixar` asks for
 * confirmation first, and `Baixar melhor lançamento` picks the first accepted row of the API order.
 */

export interface ReleaseTableProps {
  releases: ReleaseDTO[];
  /** The selected episode already has an imported file: a grab replaces it (T9.19). */
  episodeHasFile?: boolean;
}

const mutedStyle: CSSProperties = { color: 'var(--ui-text-3)', opacity: 0.72 };

const titleCellStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  minWidth: 0,
};

const reasonStyle: CSSProperties = {
  color: 'var(--ui-red)',
  fontSize: 12,
  overflowWrap: 'anywhere',
};

export function ReleaseTable({
  releases,
  episodeHasFile = false,
}: ReleaseTableProps): ReactElement {
  const { grabbingId, grab } = useGrabRelease();
  const [blocked, setBlocked] = useState<ApiError | null>(null);
  const [replaceTarget, setReplaceTarget] = useState<ReleaseDTO | null>(null);

  /** The one grab path: a direct `Baixar` and the "Substituir" confirmation both end up here. */
  const runGrab = useCallback(
    (release: ReleaseDTO): void => {
      setBlocked(null);
      void grab(release).then((result) => {
        if (!result.ok && result.blocked !== null) setBlocked(result.blocked);
      });
    },
    [grab],
  );

  /** A grab on an episode that already has a file goes through the confirmation first (T9.19). */
  const handleGrab = useCallback(
    (release: ReleaseDTO): void => {
      if (episodeHasFile) {
        setReplaceTarget(release);
        return;
      }
      runGrab(release);
    },
    [episodeHasFile, runGrab],
  );

  const handleConfirmReplace = useCallback((): void => {
    const target = replaceTarget;
    setReplaceTarget(null);
    if (target !== null) runGrab(target);
  }, [replaceTarget, runGrab]);

  // The API already returns accepted → unsure, score desc, seeders desc (`GET …/releases`), so the
  // first accepted row of this array is the highest-scoring one: never re-sort here.
  const best = releases.find(isGrabbable) ?? null;

  const columns: DataTableColumn<ReleaseDTO>[] = [
    {
      key: 'title',
      header: 'Título',
      render: (release) => {
        const muted = release.verdict === 'rejected' ? mutedStyle : undefined;
        return (
          <div style={titleCellStyle}>
            <span style={muted}>{release.title}</span>
            {release.rejectedReason !== null && release.rejectedReason !== '' ? (
              <span style={reasonStyle}>{rejectedReasonLabel(release.rejectedReason)}</span>
            ) : null}
          </div>
        );
      },
    },
    {
      key: 'indexer',
      header: 'Indexador',
      render: (release) => (
        <span style={release.verdict === 'rejected' ? mutedStyle : undefined}>
          {release.indexer}
        </span>
      ),
    },
    {
      key: 'size',
      header: 'Tamanho',
      align: 'right',
      render: (release) => (
        <span style={release.verdict === 'rejected' ? mutedStyle : undefined}>
          {formatBytes(release.size)}
        </span>
      ),
    },
    {
      key: 'seeders',
      header: 'Seeders',
      align: 'right',
      render: (release) => (
        <span style={release.verdict === 'rejected' ? mutedStyle : undefined}>
          {release.seeders}
        </span>
      ),
    },
    {
      key: 'resolution',
      header: 'Resolução',
      render: (release) => (
        <span style={release.verdict === 'rejected' ? mutedStyle : undefined}>
          {resolutionLabel(release)}
        </span>
      ),
    },
    {
      key: 'group',
      header: 'Grupo',
      render: (release) => (
        <span style={release.verdict === 'rejected' ? mutedStyle : undefined}>
          {groupLabel(release)}
        </span>
      ),
    },
    {
      key: 'subs',
      header: 'Legendas',
      render: (release) => (
        <span style={release.verdict === 'rejected' ? mutedStyle : undefined}>
          {subsLabel(release.parsed.subs)}
        </span>
      ),
    },
    {
      key: 'score',
      header: 'Pontos',
      align: 'right',
      render: (release) => (
        <span style={release.verdict === 'rejected' ? mutedStyle : undefined}>
          {scoreLabel(release)}
        </span>
      ),
    },
    {
      key: 'verdict',
      header: 'Veredito',
      render: (release) => (
        <Badge tone={verdictTone(release.verdict)} variant="soft">
          {verdictLabel(release.verdict)}
        </Badge>
      ),
    },
    {
      key: 'action',
      header: 'Ação',
      align: 'right',
      render: (release) =>
        isGrabbable(release) ? (
          <Button
            size="sm"
            loading={grabbingId === release.id}
            loadingLabel="Enviando"
            disabled={grabbingId !== null && grabbingId !== release.id}
            onClick={() => handleGrab(release)}
          >
            Baixar
          </Button>
        ) : null,
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <Button
          size="sm"
          loading={grabbingId !== null}
          loadingLabel="Enviando"
          disabled={best === null || grabbingId !== null}
          onClick={() => {
            if (best !== null) handleGrab(best);
          }}
        >
          Baixar melhor lançamento
        </Button>
      </div>

      {blocked !== null ? (
        <Alert tone="warning" title="Release bloqueado">
          {blocked.message}
        </Alert>
      ) : null}

      <DataTable
        ariaLabel="Lançamentos"
        columns={columns}
        rows={releases}
        rowKey={(release) => String(release.id)}
        emptyState={<span>Nenhum lançamento encontrado.</span>}
      />

      <ConfirmModal
        open={replaceTarget !== null}
        danger
        title="Substituir arquivo"
        message={`O episódio já tem um arquivo importado. Baixar "${replaceTarget?.title ?? ''}" e deixar o importador substituir o arquivo atual?`}
        confirmLabel="Substituir"
        cancelLabel="Cancelar"
        onCancel={() => setReplaceTarget(null)}
        onConfirm={handleConfirmReplace}
      />
    </div>
  );
}
