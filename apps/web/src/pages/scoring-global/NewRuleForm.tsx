import type { ReactElement } from 'react';
import { Button, FormField, NumberField, Section, Select, TextInput } from '@ravileal/ui';
import { SOURCE_HINTS, SOURCE_LABELS } from './constants';
import { slugify } from './form';
import type { RuleSource } from './types';
import type { NewSetForm } from './useNewSetForm';

export interface NewRuleFormProps {
  form: NewSetForm;
  /** The id derived from the label is already a criterion of the profile. */
  idTaken: boolean;
}

/**
 * The "Nova regra" form. The source the reader picks decides the fields and the button — a title or
 * description criterion asks for a name, a seeders one asks for a numeric band — so the editor and
 * the data behind it always match. The id names the weight keys and is derived from the name
 * (T13.8), never typed.
 */
export const NewRuleForm = ({ form, idTaken }: NewRuleFormProps): ReactElement => (
  <Section
    title="Nova regra"
    subtitle="A fonte decide o avaliador: título é padrão de texto, descrição é marca embutida, seeders é faixa numérica."
  >
    <div style={{ display: 'grid', gap: 12 }}>
      <FormField label="Fonte da regra" hint={SOURCE_HINTS[form.source]}>
        <Select
          ariaLabel="Fonte da regra"
          value={form.source}
          options={[
            { value: 'title', label: SOURCE_LABELS.title },
            { value: 'description', label: SOURCE_LABELS.description },
            { value: 'seeders', label: SOURCE_LABELS.seeders },
          ]}
          onChange={(value) => form.changeSource(value as RuleSource)}
        />
      </FormField>

      {form.source === 'seeders' ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 160px', minWidth: 0 }}>
            <NumberField
              label="Seeders mínimos"
              ariaLabel="Seeders mínimos da nova faixa"
              min={1}
              max={100000}
              step={1}
              value={form.tierMin}
              onChange={form.changeTierMin}
            />
          </div>
          <div style={{ flex: '1 1 200px', minWidth: 0 }}>
            <NumberField
              label="Seeders máximos (0 = sem limite)"
              ariaLabel="Seeders máximos da nova faixa"
              min={0}
              max={100000}
              step={1}
              value={form.tierMax}
              onChange={form.changeTierMax}
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Button
              size="sm"
              onClick={form.confirmTier}
              disabled={form.tierMax > 0 && form.tierMax < form.tierMin}
            >
              Criar faixa
            </Button>
            <Button variant="secondary" size="sm" onClick={form.reset}>
              Cancelar
            </Button>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 320px', minWidth: 0 }}>
            <FormField
              label="Rótulo do critério"
              hint="Como o critério aparece na tela; o identificador sai daqui."
              error={idTaken ? 'Já existe um critério com esse identificador.' : undefined}
            >
              <TextInput
                value={form.label}
                placeholder="Áudio"
                invalid={idTaken}
                onChange={(event) => form.changeLabel(event.target.value)}
              />
            </FormField>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Button
              size="sm"
              onClick={form.confirmSet}
              disabled={slugify(form.id) === '' || form.label.trim() === '' || idTaken}
            >
              Criar critério
            </Button>
            <Button variant="secondary" size="sm" onClick={form.reset}>
              Cancelar
            </Button>
          </div>
        </div>
      )}
    </div>
  </Section>
);
