import { useMemo } from 'react';
import type { ReactElement } from 'react';
import { Button } from '@ravileal/ui';
import { valueSetsOf } from '../../api/scoring';
import type { ScoringProfile } from '../../api/scoring';
import { NewRuleForm } from './NewRuleForm';
import { isIdTaken, seederRowsOf, valueRowsOf } from './form';
import { SeedersCard } from './SeedersCard';
import type { FormProfile } from './types';
import type { OpenSets } from './useOpenSets';
import type { NewSetForm } from './useNewSetForm';
import type { ProfileEditor } from './useProfileEditor';
import type { SeederEditor } from './useSeederTiers';
import { ValueSetCard } from './ValueSetCard';

export interface ValuesTabProps {
  profile: FormProfile;
  savedProfile: ScoringProfile | null;
  editor: ProfileEditor;
  seeders: SeederEditor;
  form: NewSetForm;
  open: OpenSets;
}

/**
 * Tab 1: the value-set editor. One card per criterion the payload names (T13.8), the seeders card,
 * and the form that creates another criterion. Every card is folded by default and the rules live
 * under its header, so the tab reads as a list of criteria instead of five stacked editors.
 */
export const ValuesTab = ({
  profile,
  savedProfile,
  editor,
  seeders,
  form,
  open,
}: ValuesTabProps): ReactElement => {
  const models = useMemo(
    () =>
      valueSetsOf(profile).sets.map((set) => ({
        set,
        rows: valueRowsOf(profile, savedProfile, set),
      })),
    [profile, savedProfile],
  );
  const tiers = useMemo(() => seederRowsOf(profile, savedProfile), [profile, savedProfile]);
  const idTaken = isIdTaken(profile, form.id);

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <span className="ui-card-subtitle">
          Cada regra declara de onde lê o dado: o título do torrent vira padrão de texto, a
          descrição do torrent vira marca embutida (lida só quando o título não decide) e os
          metadados viram faixa numérica. O primeiro item que casar vale os pontos.
        </span>
        {form.adding ? null : (
          <Button variant="secondary" size="sm" onClick={form.start}>
            Adicionar regra
          </Button>
        )}
      </div>

      {form.adding ? <NewRuleForm form={form} idTaken={idTaken} /> : null}

      <div style={{ display: 'grid', gap: 12 }}>
        {models.map((model) => (
          <ValueSetCard
            key={model.set.id}
            model={model}
            open={open.openSets.includes(model.set.id)}
            onToggle={() => open.toggleSet(model.set.id)}
            handlers={{
              onAddValue: () => {
                open.openSet(model.set.id);
                editor.addRule(model.set.id);
              },
              onRemoveSet: () => editor.removeSet(model.set.id),
              onLabelChange: (index, label) => editor.changeLabel(model.set.id, index, label),
              onPatternsChange: (index, patterns) =>
                editor.changePatterns(model.set.id, index, patterns),
              onTokensChange: (index, tokens) => editor.changeTokens(model.set.id, index, tokens),
              onWeightChange: (index, weight) => editor.changeWeight(model.set.id, index, weight),
              onRemoveRule: (index) => editor.removeRule(model.set.id, index),
            }}
          />
        ))}

        <SeedersCard
          rows={tiers}
          open={open.seedersOpen}
          onToggle={open.toggleSeeders}
          handlers={{
            onAdd: seeders.add,
            onMinChange: seeders.changeMin,
            onMaxChange: seeders.changeMax,
            onWeightChange: seeders.changeWeight,
            onRemove: seeders.remove,
          }}
        />
      </div>
    </div>
  );
};
