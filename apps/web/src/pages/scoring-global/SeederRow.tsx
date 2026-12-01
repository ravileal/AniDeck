import type { ReactElement } from 'react';
import { Badge, ListRow, NumberField, NumberStepper } from '@ravileal/ui';
import { seederTierLabel } from '../../api/scoring';
import { RowIconActions } from '../components/RowIconActions';
import { SEEDER_COLUMNS } from './constants';

export interface SeederRowHandlers {
  onMinSeedersChange: (minSeeders: number) => void;
  onMaxSeedersChange: (maxSeeders: number) => void;
  onWeightChange: (weight: number) => void;
  onRemove: () => void;
}

export interface SeederRowProps {
  index: number;
  minSeeders: number;
  maxSeeders: number | undefined;
  weight: number;
  handlers: SeederRowHandlers;
}

/**
 * One seeder band: the numeric range the torrent's metadata must fall in and the points it earns.
 * This is the `seeders` source's editor — no pattern field, because nothing about a seeder count is
 * written in the title.
 */
export const SeederRow = ({
  index,
  minSeeders,
  maxSeeders,
  weight,
  handlers,
}: SeederRowProps): ReactElement => (
  <ListRow
    borderBottom
    style={{
      flexWrap: 'wrap',
      alignItems: 'flex-end',
      gap: 12,
    }}
  >
    <div
      style={{
        flex: SEEDER_COLUMNS.band,
        minWidth: 0,
        display: 'flex',
        gap: 8,
        alignItems: 'flex-end',
        flexWrap: 'wrap',
      }}
    >
      <div style={{ flex: '1 1 120px', minWidth: 0 }}>
        <NumberField
          label="Mínimo"
          ariaLabel={`Seeders mínimos da faixa ${index + 1}`}
          min={1}
          max={100000}
          step={1}
          value={minSeeders}
          onChange={handlers.onMinSeedersChange}
        />
      </div>
      <div style={{ flex: '1 1 140px', minWidth: 0 }}>
        <NumberField
          label="Máximo"
          ariaLabel={`Seeders máximos da faixa ${index + 1}`}
          min={0}
          max={100000}
          step={1}
          value={maxSeeders ?? 0}
          onChange={handlers.onMaxSeedersChange}
        />
      </div>
      <Badge tone="neutral">{seederTierLabel({ minSeeders, maxSeeders, weight })}</Badge>
    </div>
    <div style={{ flex: SEEDER_COLUMNS.weight }}>
      <NumberStepper
        ariaLabel={`Peso da faixa ${seederTierLabel({ minSeeders, maxSeeders, weight })}`}
        min={-100}
        max={100}
        step={1}
        value={weight}
        onChange={handlers.onWeightChange}
      />
    </div>
    <RowIconActions
      onDelete={handlers.onRemove}
      editLabel={`Editar faixa ${seederTierLabel({ minSeeders, maxSeeders, weight })}`}
      deleteLabel={`Remover faixa ${seederTierLabel({ minSeeders, maxSeeders, weight })}`}
      cancelLabel="Cancelar"
    />
  </ListRow>
);
