import { useState } from 'react';
import type { ReactElement } from 'react';
import { Alert, Button, Skeleton, Tabs } from '@ravileal/ui';
import type { DataTableColumn } from '@ravileal/ui';
import type { ScoringPreviewRow } from '../api/scoring';
import { PreviewTab } from './scoring-global/PreviewTab';
import { ScoringHeader } from './scoring-global/ScoringHeader';
import { SearchTab } from './scoring-global/SearchTab';
import { TitlesTab } from './scoring-global/TitlesTab';
import { TABS } from './scoring-global/constants';
import type { TabId } from './scoring-global/constants';
import { pageSubtitle, tabLabelOf } from './scoring-global/copy';
import { isDirty, showEpisodeSelectorOf } from './scoring-global/form';
import { useNewSetForm } from './scoring-global/useNewSetForm';
import { useOpenSets } from './scoring-global/useOpenSets';
import { usePreviewScoring } from './scoring-global/usePreviewScoring';
import { useProfileEditor } from './scoring-global/useProfileEditor';
import { useScoringDoc } from './scoring-global/useScoringDoc';
import { useSeederTiers } from './scoring-global/useSeederTiers';
import { useSeriesList } from './scoring-global/useSeriesList';
import { ValuesTab } from './scoring-global/ValuesTab';

/**
 * The preview table: one line per approved release, in download order — row 0 is what the
 * automatic download would take. `Título` links to the torrent page in a new tab when the indexer
 * gave one, and a pack row names the file it would fetch right under the title.
 */
const PREVIEW_COLUMNS: DataTableColumn<ScoringPreviewRow>[] = [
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
 * `/scoring` — the one global rules screen (task T11.3, criteria as data in T12.3).
 *
 * The screen is the value-set editor the per-series page could not be: every criterion is a
 * section built from `profile.values.sets`, and each value is addable, renameable and removable;
 * one profile feeds every series that has no override. The header owns save/reset/discard so they
 * work from any of the four numbered tabs; nothing here scores a release — the API is the single
 * source of truth.
 *
 * The page is the container only: `scoring-global/` holds the hooks (document, editors, preview),
 * the pure derivations they call and the presentational tabs, so every rule this screen enforces
 * is testable without a render.
 */
export function ScoringGlobalPage(): ReactElement {
  const doc = useScoringDoc();
  const editor = useProfileEditor(doc.setProfile, doc.savedProfile);
  const seeders = useSeederTiers(doc.setProfile, doc.savedProfile);
  const open = useOpenSets();
  const form = useNewSetForm(doc.setProfile, open.openSet);
  const library = useSeriesList();
  const preview = usePreviewScoring(doc.profile);
  const [tab, setTab] = useState<TabId>('values');

  if (doc.loading) {
    return (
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
  }

  if (doc.loadError !== null || doc.data === null || doc.profile === null) {
    return (
      <Alert
        tone="danger"
        title="Não foi possível carregar as regras de pontuação"
        action={
          <Button variant="secondary" size="sm" onClick={doc.reload}>
            Tentar novamente
          </Button>
        }
      >
        {doc.loadError ?? 'Resposta vazia do servidor.'}
      </Alert>
    );
  }

  const dirty = doc.savedProfile !== null && isDirty(doc.savedProfile, doc.profile);

  return (
    <section className="scoring-page" style={{ display: 'grid', gap: 16 }}>
      <ScoringHeader
        subtitle={pageSubtitle(doc.data.stored, dirty)}
        saving={doc.saving}
        success={doc.success}
        errors={doc.errors}
        errorTitle={doc.errorTitle}
        actions={{ onSave: doc.save, onRestore: doc.restore, onDiscard: doc.discard }}
      />

      <Tabs
        items={[...TABS]}
        value={tab}
        onChange={(id) => setTab(id as TabId)}
        ariaLabel="Grupos de regras globais"
      />

      <div role="tabpanel" aria-label={tabLabelOf(tab)} style={{ display: 'grid', gap: 16 }}>
        {tab === 'values' ? (
          <ValuesTab
            profile={doc.profile}
            savedProfile={doc.savedProfile}
            editor={editor}
            seeders={seeders}
            form={form}
            open={open}
          />
        ) : null}

        {tab === 'search' ? (
          <SearchTab profile={doc.profile} onChange={editor.updateProfile} />
        ) : null}

        {tab === 'titles' ? (
          <TitlesTab profile={doc.profile} onChange={editor.updateProfile} />
        ) : null}

        {tab === 'preview' ? (
          <PreviewTab
            state={{
              seriesOptions: library.options,
              selectedSeriesId: preview.selectedSeriesId,
              previewEpisode: preview.previewEpisode,
              preview: preview.preview,
              previewing: preview.previewing,
              previewErrors: preview.previewErrors,
              seriesError: library.seriesError,
              showEpisodeSelector: showEpisodeSelectorOf(
                library.series,
                preview.selectedSeriesId,
                preview.preview,
              ),
            }}
            handlers={{
              onSelectSeries: preview.selectSeries,
              onEpisodeChange: preview.changeEpisode,
            }}
            columns={PREVIEW_COLUMNS}
          />
        ) : null}
      </div>
    </section>
  );
}
