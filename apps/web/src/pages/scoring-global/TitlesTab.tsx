import type { ReactElement } from 'react';
import { Section, TagInput } from '@ravileal/ui';
import type { ScoringProfile } from '../../api/scoring';
import { TITLE_FIELDS } from './constants';
import type { FormProfile } from './types';

export interface TitlesTabProps {
  profile: FormProfile;
  onChange: (patch: Partial<Omit<ScoringProfile, 'values'>>) => void;
}

/** Tab 3: the four title lists, each a tag field with its own explanation. */
export const TitlesTab = ({ profile, onChange }: TitlesTabProps): ReactElement => (
  <Section
    title="Títulos e termos"
    subtitle="Como o título bruto de cada lançamento é comparado com o que você quer."
  >
    <div style={{ display: 'grid', gap: 16, maxWidth: 640 }}>
      {TITLE_FIELDS.map((field) => (
        <TagInput
          key={field.key}
          label={field.label}
          hint={field.explanation}
          value={profile[field.key]}
          onChange={(values) => onChange({ [field.key]: values })}
          inputAriaLabel={`Novo termo em ${field.label}`}
          addLabel={field.addLabel}
          removeLabel={(term) => `Remover termo ${term}`}
          emptyLabel="Nenhum termo"
          placeholder="Termo do título"
        />
      ))}
    </div>
  </Section>
);
