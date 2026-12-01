import type { ReactElement } from 'react';
import { Badge, Button, ListCard } from '@ravileal/ui';
import { CollapsibleSection } from '../components/CollapsibleSection';
import { SEEDER_SUBTITLE, SOURCE_LABELS } from './constants';
import { ruleCountLabel } from './copy';
import { RowLegend } from './RowLegend';
import { SeederRow } from './SeederRow';
import type { SeederRowModel } from './types';

export interface SeedersCardHandlers {
  onAdd: () => void;
  onMinChange: (index: number, minSeeders: number) => void;
  onMaxChange: (index: number, maxSeeders: number) => void;
  onWeightChange: (index: number, weight: number) => void;
  onRemove: (index: number) => void;
}

export interface SeedersCardProps {
  rows: SeederRowModel[];
  open: boolean;
  onToggle: () => void;
  handlers: SeedersCardHandlers;
}

/**
 * The seeders card: the same collapsible shape as a criterion, over the numeric bands the scorer
 * reads. Its evaluator is a range, not a pattern, which is why it explains itself with its own
 * sentence instead of the criteria one.
 */
export const SeedersCard = ({ rows, open, onToggle, handlers }: SeedersCardProps): ReactElement => (
  <CollapsibleSection
    title="Seeders"
    open={open}
    onToggle={onToggle}
    meta={
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <Badge tone="accent">{SOURCE_LABELS.seeders}</Badge>
        <Badge tone="neutral">{ruleCountLabel(rows.length)}</Badge>
      </span>
    }
    subtitle={SEEDER_SUBTITLE}
    actions={
      <Button variant="secondary" size="sm" onClick={handlers.onAdd}>
        Adicionar faixa
      </Button>
    }
  >
    <RowLegend lines={['Mínimo · Máximo · Peso']} />
    <ListCard>
      {rows.map((row, index) => (
        <SeederRow
          key={`seeder:${index}`}
          index={index}
          minSeeders={row.minSeeders}
          maxSeeders={row.maxSeeders}
          weight={row.weight}
          handlers={{
            onMinSeedersChange: (minSeeders) => handlers.onMinChange(index, minSeeders),
            onMaxSeedersChange: (maxSeeders) => handlers.onMaxChange(index, maxSeeders),
            onWeightChange: (weight) => handlers.onWeightChange(index, weight),
            onRemove: () => handlers.onRemove(index),
          }}
        />
      ))}
    </ListCard>
  </CollapsibleSection>
);
