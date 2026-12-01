import type { ReactElement } from 'react';
import { useState } from 'react';
import { Alert, Button, EmptyState, PageHeader, Tabs } from '@ravileal/ui';
import { Link, useNavigate } from 'react-router-dom';
import { ErrorAlert, SourceBanner } from './scoring/SourceBanner';
import { TABS, pageSubtitle, tabLabelOf } from './scoring/copy';
import type { TabId } from './scoring/copy';
import { ScoringTabBody } from './scoring/panels';
import { ScoringLoading } from './scoring/previewColumns';
import { useScoringForm } from './scoring/useScoringForm';

/**
 * `/series/:id/scoring` — the per-series override of the scoring rules (T9.11, setup layout in
 * T9.13, global inheritance in T11.4).
 *
 * The screen follows the setup pattern instead of one long scroll: a `PageHeader` that owns
 * save/restore/discard, and four numbered tabs — the attribute weights, the five title lists, the
 * size/language rules and the debounced preview. Each tab body renders one panel at a time; the
 * page draws the `role="tabpanel"` wrapper itself because `Tabs` only renders the tab strip.
 *
 * A series stores only what it changes. The value sets and Nyaa categories are global and are
 * shown here read-only; the weight inputs read the key the API names per value
 * (`attributes[].value.key`), so a value added on `/scoring` is editable here without a code
 * change. Nothing here scores a release — the API is the single source of truth.
 *
 * The form state itself lives in `scoring/useScoringForm` and the panels in `scoring/panels`, so
 * this file is the layout: where each answer goes, and nothing else.
 */
export function ScoringPage(): ReactElement {
  const form = useScoringForm();
  const navigate = useNavigate();
  const [tab, setTab] = useState<TabId>('attributes');

  if (!form.validId) {
    return (
      <EmptyState
        title="Série não encontrada"
        description="O identificador na URL não é válido."
        action={
          <Link className="app-link" to="/">
            Voltar para a biblioteca
          </Link>
        }
      />
    );
  }

  if (form.loading) return <ScoringLoading />;

  if (form.loadError !== null || form.data === null || form.profile === null) {
    return (
      <Alert
        tone="danger"
        title="Não foi possível carregar as regras de pontuação"
        action={
          <Button variant="secondary" size="sm" onClick={form.reload}>
            Tentar novamente
          </Button>
        }
      >
        {form.loadError ?? 'Resposta vazia do servidor.'}
      </Alert>
    );
  }

  const data = form.data;
  const profile = form.profile;
  const subtitle = pageSubtitle(data, form.dirty);

  return (
    <section className="scoring-page" style={{ display: 'grid', gap: 16 }}>
      <PageHeader
        title="Regras de pontuação"
        subtitle={subtitle}
        onBack={() => navigate(`/series/${form.seriesId}`)}
        backLabel="Voltar para a série"
        actions={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Button onClick={form.save} disabled={form.saving}>
              {form.saving ? 'Salvando…' : 'Salvar'}
            </Button>
            <Button variant="secondary" onClick={form.reset} disabled={form.saving}>
              Restaurar padrão
            </Button>
            <Button
              variant="secondary"
              onClick={form.discard}
              disabled={form.saving || !form.dirty}
            >
              Descartar
            </Button>
          </div>
        }
      />

      {form.success !== null ? (
        <Alert tone="success" title="Regras salvas">
          {form.success}
        </Alert>
      ) : null}

      <ErrorAlert errors={form.errors} />

      {data.source !== undefined ? (
        <SourceBanner source={data.source} onReset={form.reset} busy={form.saving} />
      ) : null}

      <Tabs
        items={[...TABS]}
        value={tab}
        onChange={(id) => setTab(id as TabId)}
        ariaLabel="Grupos de regras"
      />

      <div role="tabpanel" aria-label={tabLabelOf(tab)} style={{ display: 'grid', gap: 16 }}>
        <ScoringTabBody
          tab={tab}
          groups={form.groups}
          profile={profile}
          preview={form.preview}
          previewing={form.previewing}
          releaseCount={data.releaseCount}
          onWeight={form.editWeight}
          onList={form.editList}
          onProfile={form.editProfile}
        />
      </div>
    </section>
  );
}
