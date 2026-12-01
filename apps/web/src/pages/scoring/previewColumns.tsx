import type { ReactElement } from 'react';
import { Skeleton } from '@ravileal/ui';
import type { DataTableColumn } from '@ravileal/ui';
import type { ScoringPreviewRow } from '../../api/scoring';

/**
 * The two pieces of UI the two rules screens must render identically.
 *
 * `/scoring` (global) and `/series/:id/scoring` (per-series) are different screens over the same
 * answer: both preview what the rules would download and both wait on the same read. The preview
 * table and the loading placeholder therefore live here, in one module, instead of being copied
 * into each page — a column added to one screen is a column added to both.
 */

/**
 * The preview table: one line per approved release, in download order — row 0 is what the
 * automatic download would take. `Título` links to the torrent page in a new tab when the indexer
 * gave one, and a pack row names the file it would fetch right under the title.
 */
export const PREVIEW_COLUMNS: DataTableColumn<ScoringPreviewRow>[] = [
  {
    key: 'title',
    header: 'Título',
    render: (row) => (
      <div style={{ display: 'grid', gap: 2 }}>
        {row.url === null ? (
          <span>{row.title}</span>
        ) : (
          <a className="app-link" href={row.url} target="_blank" rel="noopener noreferrer">
            {row.title}
          </a>
        )}
        {row.isPack && row.file !== null ? (
          <span className="ui-form-hint" style={{ overflowWrap: 'anywhere' }}>
            {row.file}
          </span>
        ) : null}
      </div>
    ),
  },
  { key: 'score', header: 'Pontos', render: (row) => row.score, align: 'right' },
  {
    key: 'reasons',
    header: 'Motivos',
    render: (row) => <span className="ui-form-hint">{row.reasons.slice(0, 3).join(' · ')}</span>,
  },
];

/**
 * The placeholder both pages paint while the profile is being read: a header line and the two
 * blocks the screen will replace it with, announced as one `status` so a screen reader says what
 * is happening exactly once.
 */
export const ScoringLoading = (): ReactElement => (
  <div
    role="status"
    aria-label="Carregando regras de pontuação"
    style={{ display: 'grid', gap: 12 }}
  >
    <Skeleton width="50%" height={28} />
    <Skeleton width="100%" height={220} />
    <Skeleton width="100%" height={260} />
  </div>
);
