import type { ReactElement } from 'react';
import {
  Alert,
  DataTable,
  EmptyState,
  FormField,
  NumberField,
  Section,
  Select,
} from '@ravileal/ui';
import type { DataTableColumn } from '@ravileal/ui';
import type { ScoringPreviewDTO, ScoringPreviewRow } from '../../api/scoring';

export interface PreviewTabState {
  seriesOptions: { value: number; label: string }[];
  selectedSeriesId: number | null;
  previewEpisode: number | null;
  preview: ScoringPreviewDTO | null;
  previewing: boolean;
  previewErrors: string[];
  seriesError: string | null;
  showEpisodeSelector: boolean;
}

export interface PreviewTabHandlers {
  onSelectSeries: (seriesId: number) => void;
  onEpisodeChange: (episode: number) => void;
}

export interface PreviewTabProps {
  state: PreviewTabState;
  handlers: PreviewTabHandlers;
  /** The table spec, owned by the page like the columns of the per-series screen. */
  columns: DataTableColumn<ScoringPreviewRow>[];
}

/** Tab 4: what the rules above would download, re-scored against the stored releases of a series. */
export const PreviewTab = ({ state, handlers, columns }: PreviewTabProps): ReactElement => (
  <Section
    title="Prévia"
    subtitle="O que as regras acima baixariam. Download automático pega a primeira linha desta lista."
  >
    <div style={{ display: 'grid', gap: 16 }}>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 320px', maxWidth: 420, minWidth: 0 }}>
          <FormField
            label="Série"
            hint="A prévia re-pontua os lançamentos reais desta série; nada é gravado."
          >
            <Select
              ariaLabel="Série para a prévia"
              value={state.selectedSeriesId}
              options={state.seriesOptions}
              placeholder="Escolha uma série"
              onChange={(value) => handlers.onSelectSeries(Number(value))}
            />
          </FormField>
        </div>
        {state.showEpisodeSelector ? (
          <div style={{ flex: '0 1 220px', maxWidth: 220, minWidth: 0 }}>
            <FormField
              label="Episódio"
              hint="O episódio que o download automático tentaria; o padrão é o próximo sem arquivo."
            >
              <NumberField
                label="Episódio"
                labelHidden
                ariaLabel="Episódio da prévia do download"
                min={1}
                max={9999}
                step={1}
                value={state.previewEpisode ?? state.preview?.episode ?? 1}
                onChange={(value) => handlers.onEpisodeChange(value)}
              />
            </FormField>
          </div>
        ) : null}
      </div>

      {state.seriesError !== null ? (
        <Alert tone="danger" title="Não foi possível carregar a biblioteca">
          {state.seriesError}
        </Alert>
      ) : null}

      {state.previewErrors.length > 0 ? (
        <Alert tone="danger" title="Não foi possível calcular a prévia">
          <ul style={{ display: 'grid', gap: 2 }}>
            {state.previewErrors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        </Alert>
      ) : null}

      <PreviewBody state={state} columns={columns} />
    </div>
  </Section>
);

/** The ranking, or the sentence that explains why there is no table to draw. */
const PreviewBody = ({
  state,
  columns,
}: {
  state: PreviewTabState;
  columns: DataTableColumn<ScoringPreviewRow>[];
}): ReactElement => {
  const { preview } = state;
  if (state.selectedSeriesId === null) {
    return (
      <EmptyState
        title="Escolha uma série para a prévia"
        description="A prévia precisa de uma série da biblioteca com lançamentos armazenados para pontuar."
      />
    );
  }
  if (preview !== null && preview.releaseCount === 0) {
    return (
      <EmptyState
        title="Sem lançamentos armazenados"
        description="Esta série ainda não tem lançamentos salvos para pontuar; a prévia não inventa linhas."
      />
    );
  }
  if (preview !== null && preview.approvedCount === 0) {
    return (
      <EmptyState
        title="Nenhum lançamento aprovado"
        description="Com estas regras nada seria baixado para este episódio: o download automático responderia `no_release`."
      />
    );
  }
  if (preview !== null) {
    return (
      <DataTable
        ariaLabel="Prévia da pontuação global"
        columns={columns}
        rows={preview.rows}
        rowKey={(row) => String(row.id)}
      />
    );
  }
  return (
    <div className="ui-card-subtitle" role="status">
      {state.previewing ? 'Calculando a prévia…' : 'Selecione uma série para começar.'}
    </div>
  );
};
