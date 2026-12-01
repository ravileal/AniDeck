import { useRef } from 'react';
import type { ReactElement } from 'react';
import { ListRow, NumberStepper, TagInput, TextInput } from '@ravileal/ui';
import type { AttributeRule, AttributeSource } from '../../api/scoring';
import { RowIconActions } from '../components/RowIconActions';
import { VALUE_COLUMNS } from './constants';
import { valueDisplayName } from './copy';
import { TokenPicker } from './TokenPicker';

export interface ValueRowHandlers {
  onLabelChange: (label: string) => void;
  onPatternsChange: (patterns: string[]) => void;
  onTokensChange: (tokens: string[]) => void;
  onWeightChange: (weight: number) => void;
  onRemove: () => void;
}

export interface ValueRowProps {
  title: string;
  rule: AttributeRule;
  index: number;
  weight: number;
  /** Where the criterion reads: `title` edits patterns, `description` edits built-in marks. */
  source: AttributeSource;
  /** A set with one value keeps it, so the row has no remove action. */
  removable: boolean;
  handlers: ValueRowHandlers;
}

/**
 * One value rule: the name the reader gives it, the points it is worth, its matcher and the remove
 * action.
 *
 * The row used to ask for an `id` beside the label and to carry a `Bloqueia` switch (T13.7). Both
 * are gone (T13.8): the id only names the weight key and is derived from the name (`PT-BR → ptbr`),
 * and "never download this" is a very negative weight, because the total above zero is the gate.
 * One editable name and one number is the whole row.
 */
export const ValueRow = ({
  title,
  rule,
  index,
  weight,
  source,
  removable,
  handlers,
}: ValueRowProps): ReactElement => {
  const labelInput = useRef<HTMLInputElement>(null);
  const displayName = valueDisplayName(rule, index);

  return (
    <ListRow
      borderBottom
      style={{
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 12,
      }}
    >
      <div style={{ flex: VALUE_COLUMNS.label, minWidth: 0 }}>
        <TextInput
          ref={labelInput}
          aria-label={`Rótulo do valor ${index + 1} de ${title}`}
          placeholder="Rótulo"
          value={rule.label ?? ''}
          onChange={(event) => handlers.onLabelChange(event.target.value)}
        />
      </div>
      <div style={{ flex: VALUE_COLUMNS.weight }}>
        <NumberStepper
          ariaLabel={`Peso de ${displayName} em ${title}`}
          min={-100}
          max={100}
          step={1}
          value={weight}
          onChange={handlers.onWeightChange}
        />
      </div>
      {removable ? (
        <RowIconActions
          onEdit={() => labelInput.current?.focus()}
          onDelete={handlers.onRemove}
          editLabel={`Editar ${displayName}`}
          deleteLabel={`Remover ${displayName}`}
          cancelLabel="Cancelar"
        />
      ) : (
        <span aria-hidden="true" />
      )}
      {/* The matcher gets its own line: a `/regex/` chip or six marks are the widest content. */}
      <div style={{ flex: '1 1 100%', minWidth: 0 }}>
        {source === 'description' ? (
          <TokenPicker
            tokens={rule.tokens ?? []}
            name={displayName}
            title={title}
            onChange={handlers.onTokensChange}
          />
        ) : (
          <TagInput
            value={rule.patterns}
            onChange={handlers.onPatternsChange}
            inputAriaLabel={`Padrões do valor ${index + 1} de ${title}`}
            addLabel={`Adicionar padrão a ${displayName}`}
            removeLabel={(pattern) => `Remover padrão ${pattern}`}
            emptyLabel="Nenhum padrão (valor de reserva)"
            placeholder="Padrão do título"
          />
        )}
      </div>
    </ListRow>
  );
};
