import type { ReactElement } from 'react';
import { ListCard, ListRow, NumberStepper, Section } from '@ravileal/ui';
import type { ScoringAttributeGroup } from '../../api/scoring';
import type { FormProfile } from './copy';
import { countLabel, groupSubtitle } from './copy';

/**
 * One attribute group: a `Section` describing what it scores and a `ListCard` with one stepper
 * per effective value. The API names the weight key of every configurable value (`key`), so a
 * resolution added on `/scoring` renders and edits here without a code change. A value that
 * carries no key (`trusted`, `category`, `size`, `group`) keeps its reported weight and is pinned
 * there: `min` and `max` collapse onto it, so every stepper gesture clamps back to the same number
 * instead of silently editing a weight the API does not read.
 */
export const AttributeGroupSection = ({
  group,
  profile,
  onChange,
}: {
  group: ScoringAttributeGroup;
  profile: FormProfile;
  onChange: (key: string, value: number) => void;
}): ReactElement => (
  <Section title={group.label} subtitle={groupSubtitle(group.key)}>
    <ListCard>
      {group.values.map((entry, index) => {
        const key = entry.key;
        const stored = key === null ? undefined : profile.weights[key];
        const weight = stored ?? entry.weight;
        const muted = entry.count === 0;

        return (
          <ListRow
            key={`${group.key}:${entry.value}`}
            borderBottom={index < group.values.length - 1}
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 132px',
              alignItems: 'center',
              gap: 12,
              opacity: muted ? 0.55 : 1,
            }}
          >
            <span style={{ display: 'grid', gap: 2 }}>
              <span className="ui-card-title">{entry.label}</span>
              <span className={muted ? 'ui-form-hint' : undefined} data-empty={muted || undefined}>
                {countLabel(entry.count)}
              </span>
            </span>
            <NumberStepper
              ariaLabel={`Peso de ${group.label} para ${entry.label}`}
              min={key === null ? weight : -100}
              max={key === null ? weight : 100}
              step={1}
              value={weight}
              onChange={(value) => {
                if (key !== null) onChange(key, value);
              }}
            />
          </ListRow>
        );
      })}
    </ListCard>
  </Section>
);
