import type { ReactElement } from 'react';
import { Alert, Button } from '@ravileal/ui';
import { Link } from 'react-router-dom';
import type { ScoringProfileSource } from '../../api/scoring';
import { sourceDescription, sourceTitle } from './copy';

/**
 * Where the numbers come from, above the tabs. A series override gets the reset button; every
 * layer links to `/scoring`, because the value sets can only be changed there.
 */
export const SourceBanner = ({
  source,
  onReset,
  busy,
}: {
  source: ScoringProfileSource;
  onReset: () => void;
  busy: boolean;
}): ReactElement => (
  <Alert
    tone={source === 'series' ? 'warning' : 'info'}
    title={sourceTitle(source)}
    action={
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {source === 'series' ? (
          <Button variant="secondary" size="sm" onClick={onReset} disabled={busy}>
            Voltar às regras globais
          </Button>
        ) : null}
        <Link className="app-link" to="/scoring">
          Editar regras globais
        </Link>
      </div>
    }
  >
    {sourceDescription(source)}
  </Alert>
);

/** The value sets are global; this tab can only tune their weights for one series. */
export const GlobalValuesNote = (): ReactElement => (
  <Alert tone="neutral" title="Os valores e os padrões são globais">
    Esta tela só ajusta quanto cada valor vale nesta série. Adicionar, remover ou mudar um padrão
    vale para todas as séries e fica nas{' '}
    <Link className="app-link" to="/scoring">
      regras globais
    </Link>
    .
  </Alert>
);

/** Every validation error the API returned, one line each, in PT-BR. */
export const ErrorAlert = ({ errors }: { errors: readonly string[] }): ReactElement | null => {
  if (errors.length === 0) return null;
  return (
    <Alert tone="danger" title="Não foi possível salvar as regras">
      <ul style={{ display: 'grid', gap: 2 }}>
        {errors.map((error) => (
          <li key={error}>{error}</li>
        ))}
      </ul>
    </Alert>
  );
};
