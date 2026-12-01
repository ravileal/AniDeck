import type { ReactElement } from 'react';
import { Button } from '@ravileal/ui';
import { DESCRIPTION_TOKENS } from '../../api/scoring';

export interface TokenPickerProps {
  tokens: readonly string[];
  name: string;
  title: string;
  onChange: (tokens: string[]) => void;
}

/**
 * The marks a description value looks for, as toggles over the closed catalogue.
 *
 * There is no text field on purpose (T14.1): the api owns the six regexes, so the reader picks a
 * language and cannot write a rule nobody can review. No mark at all is the set's fallback value.
 */
export const TokenPicker = ({ tokens, name, title, onChange }: TokenPickerProps): ReactElement => (
  <div
    role="group"
    aria-label={`Marcas do valor ${name} em ${title}`}
    style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}
  >
    {DESCRIPTION_TOKENS.map((token) => {
      const active = tokens.includes(token.id);
      return (
        <Button
          key={token.id}
          size="sm"
          variant={active ? 'primary' : 'secondary'}
          aria-pressed={active}
          onClick={() =>
            onChange(active ? tokens.filter((entry) => entry !== token.id) : [...tokens, token.id])
          }
        >
          {token.label}
        </Button>
      );
    })}
    {tokens.length === 0 ? (
      <span className="ui-form-hint">Sem marca: valor de reserva.</span>
    ) : null}
  </div>
);
