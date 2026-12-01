import type { ReactElement } from 'react';
import { FormField, NumberField, Section, Switch, TagInput } from '@ravileal/ui';
import type { ScoringProfile } from '../../api/scoring';
import type { FormProfile } from './types';

export interface SearchTabProps {
  profile: FormProfile;
  onChange: (patch: Partial<Omit<ScoringProfile, 'values'>>) => void;
}

/** Tab 2: what the system asks the indexers and how it filters the answers. */
export const SearchTab = ({ profile, onChange }: SearchTabProps): ReactElement => (
  <Section
    title="Busca nos indexadores"
    subtitle="O que o sistema pede ao Nyaa e como filtra o que volta."
  >
    <div style={{ display: 'grid', gap: 16, maxWidth: 640 }}>
      <TagInput
        label="Categorias do Nyaa"
        hint="Cada id é uma requisição de categoria ao Nyaa (1_3 = inglês, 1_2 = não inglês)."
        value={profile.categories}
        onChange={(categories) => onChange({ categories })}
        inputAriaLabel="Nova categoria do Nyaa"
        addLabel="Adicionar categoria"
        removeLabel={(category) => `Remover categoria ${category}`}
        emptyLabel="Nenhuma categoria configurada"
        placeholder="1_3"
      />

      <FormField
        label="Tamanho máximo (GiB)"
        hint="Acima deste tamanho o lançamento perde pontos; 0 desliga o limite."
      >
        <NumberField
          label="Tamanho máximo"
          labelHidden
          ariaLabel="Tamanho máximo em GiB"
          min={0}
          step={0.1}
          value={profile.maxSizeGb ?? 0}
          onChange={(value) => onChange({ maxSizeGb: value <= 0 ? undefined : value })}
        />
      </FormField>

      <Switch
        label="Preferir PT-BR"
        description="Sem uma legenda PT-BR o lançamento não pode ser aprovado, só ficar em dúvida."
        checked={profile.preferPtbr}
        onChange={(preferPtbr) => onChange({ preferPtbr })}
      />

      <TagInput
        label="Grupos preferidos"
        hint="Nome exato do grupo de lançamento (token inteiro) que ganha o bônus de grupo."
        value={profile.preferredGroups}
        onChange={(preferredGroups) => onChange({ preferredGroups })}
        inputAriaLabel="Novo grupo preferido"
        addLabel="Adicionar grupo"
        removeLabel={(group) => `Remover grupo ${group}`}
        emptyLabel="Nenhum grupo preferido"
        placeholder="SubsPlease"
      />
    </div>
  </Section>
);
