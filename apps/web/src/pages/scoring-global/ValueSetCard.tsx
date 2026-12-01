import type { ReactElement } from 'react';
import { Badge, Button, ListCard } from '@ravileal/ui';
import { CollapsibleSection } from '../components/CollapsibleSection';
import { SOURCE_LABELS, SUBS_SET_ID } from './constants';
import { legendLinesOf, ruleCountLabel, subtitleOf } from './copy';
import { RowLegend } from './RowLegend';
import type { ValueSetModel } from './types';
import { ValueRow } from './ValueRow';

export interface ValueSetCardHandlers {
  onAddValue: () => void;
  onRemoveSet: () => void;
  onLabelChange: (index: number, label: string) => void;
  onPatternsChange: (index: number, patterns: string[]) => void;
  onTokensChange: (index: number, tokens: string[]) => void;
  onWeightChange: (index: number, weight: number) => void;
  onRemoveRule: (index: number) => void;
}

export interface ValueSetCardProps {
  model: ValueSetModel;
  open: boolean;
  onToggle: () => void;
  handlers: ValueSetCardHandlers;
}

/**
 * One criterion as a collapsible card: the source badge and the rule count stay readable while it
 * is closed, and the rows underneath edit one value each. `Legendas` keeps its reserved fallback
 * and cannot be removed; every other criterion can.
 */
export const ValueSetCard = ({
  model,
  open,
  onToggle,
  handlers,
}: ValueSetCardProps): ReactElement => {
  const { set, rows } = model;

  return (
    <CollapsibleSection
      title={set.label}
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
          <Badge tone={set.source === 'description' ? 'accent' : 'info'}>
            {SOURCE_LABELS[set.source ?? 'title']}
          </Badge>
          <Badge tone="neutral">{ruleCountLabel(set.values.length)}</Badge>
        </span>
      }
      subtitle={subtitleOf(set)}
      actions={
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Button variant="secondary" size="sm" onClick={handlers.onAddValue}>
            Adicionar valor
          </Button>
          {set.id === SUBS_SET_ID ? null : (
            <Button variant="danger" size="sm" onClick={handlers.onRemoveSet}>
              Remover critério
            </Button>
          )}
        </div>
      }
    >
      <RowLegend lines={legendLinesOf(set)} />
      <ListCard>
        {rows.map((row) => (
          <ValueRow
            key={`${set.id}:${row.index}`}
            title={set.label}
            rule={row.rule}
            index={row.index}
            weight={row.weight}
            source={set.source ?? 'title'}
            removable={row.removable}
            handlers={{
              onLabelChange: (label) => handlers.onLabelChange(row.index, label),
              onPatternsChange: (patterns) => handlers.onPatternsChange(row.index, patterns),
              onTokensChange: (tokens) => handlers.onTokensChange(row.index, tokens),
              onWeightChange: (weight) => handlers.onWeightChange(row.index, weight),
              onRemove: () => handlers.onRemoveRule(row.index),
            }}
          />
        ))}
      </ListCard>
    </CollapsibleSection>
  );
};
