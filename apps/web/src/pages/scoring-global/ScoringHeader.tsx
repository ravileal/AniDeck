import type { ReactElement } from 'react';
import { Alert, Button, PageHeader } from '@ravileal/ui';

export interface ScoringHeaderActions {
  onSave: () => void;
  onRestore: () => void;
  onDiscard: () => void;
}

export interface ScoringHeaderProps {
  subtitle: string;
  saving: boolean;
  success: string | null;
  errors: string[];
  errorTitle: string;
  actions: ScoringHeaderActions;
}

/**
 * The page header owns save/reset/discard so they work from any of the four tabs, and the two
 * alert slots under it: the last verb's sentence, and every validation error of a refusal.
 */
export const ScoringHeader = ({
  subtitle,
  saving,
  success,
  errors,
  errorTitle,
  actions,
}: ScoringHeaderProps): ReactElement => (
  <>
    <PageHeader
      title="Regras de pontuação"
      subtitle={subtitle}
      actions={
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Button onClick={actions.onSave} disabled={saving}>
            {saving ? 'Salvando…' : 'Salvar'}
          </Button>
          <Button variant="secondary" onClick={actions.onRestore} disabled={saving}>
            Restaurar padrão
          </Button>
          <Button variant="secondary" onClick={actions.onDiscard} disabled={saving}>
            Descartar
          </Button>
        </div>
      }
    />

    {success !== null ? (
      <Alert tone="success" title="Tudo certo">
        {success}
      </Alert>
    ) : null}

    {errors.length > 0 ? (
      <Alert tone="danger" title={errorTitle}>
        <ul style={{ display: 'grid', gap: 2 }}>
          {errors.map((error) => (
            <li key={error}>{error}</li>
          ))}
        </ul>
      </Alert>
    ) : null}
  </>
);
