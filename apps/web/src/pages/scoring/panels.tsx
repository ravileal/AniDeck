import type { ReactElement } from 'react';
import {
  DataTable,
  EmptyState,
  FormField,
  Section,
  Switch,
  Textarea,
  TextInput,
} from '@ravileal/ui';
import type { ScoringAttributeGroup, ScoringPreviewDTO, ScoringProfile } from '../../api/scoring';
import { AttributeGroupSection } from './AttributeGroupSection';
import { GlobalValuesNote } from './SourceBanner';
import { LIST_FIELDS } from './copy';
import type { FormProfile, ListKey } from './copy';
import { PREVIEW_COLUMNS } from './previewColumns';

/** The attributes tab: the global-values note plus one section per criterion the API named. */
export const AttributesPanel = ({
  groups,
  profile,
  onChange,
}: {
  groups: readonly ScoringAttributeGroup[];
  profile: FormProfile;
  onChange: (key: string, value: number) => void;
}): ReactElement => (
  <div style={{ display: 'grid', gap: 12 }}>
    <GlobalValuesNote />
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
        gap: 12,
        alignItems: 'start',
      }}
    >
      {groups.map((group) => (
        <AttributeGroupSection
          key={group.key}
          group={group}
          profile={profile}
          onChange={onChange}
        />
      ))}
    </div>
  </div>
);

/** The five title lists, one `FormField` each, in the order the API documents them. */
export const TitlesPanel = ({
  profile,
  onChange,
}: {
  profile: FormProfile;
  onChange: (key: ListKey, raw: string) => void;
}): ReactElement => (
  <Section
    title="Listas de termos"
    subtitle="Uma entrada por linha; o texto é procurado no título de cada lançamento."
  >
    <div style={{ display: 'grid', gap: 14 }}>
      {LIST_FIELDS.map((field) => (
        <FormField key={field.key} label={field.label} hint={field.explanation}>
          <Textarea
            rows={6}
            aria-label={field.label}
            value={profile[field.key].join('\n')}
            onChange={(event) => onChange(field.key, event.target.value)}
          />
        </FormField>
      ))}
    </div>
  </Section>
);

/** Size ceiling and PT-BR preference — the two rules that are not per-attribute. */
export const LimitsPanel = ({
  profile,
  onChange,
}: {
  profile: FormProfile;
  onChange: (patch: Partial<ScoringProfile>) => void;
}): ReactElement => (
  <Section
    title="Limite e idioma"
    subtitle="Regras fixas, aplicadas a todos os lançamentos desta série."
  >
    <div style={{ display: 'grid', gap: 14, maxWidth: 420 }}>
      <FormField
        label="Tamanho máximo (GiB)"
        hint="Acima deste tamanho o lançamento perde pontos; vazio desliga o limite."
      >
        <TextInput
          type="number"
          min={0}
          step={0.1}
          value={profile.maxSizeGb ?? ''}
          onChange={(event) => {
            const raw = event.target.value;
            onChange({ maxSizeGb: raw === '' ? undefined : Number(raw) });
          }}
        />
      </FormField>

      <Switch
        label="Preferir PT-BR"
        description="Lançamentos com legendas em PT-BR ganham o peso de legendas da etapa 1."
        checked={profile.preferPtbr}
        onChange={(checked) => onChange({ preferPtbr: checked })}
      />
    </div>
  </Section>
);

/** What the pending edit would download for the episode; filled by the debounced preview. */
export const PreviewPanel = ({
  releaseCount,
  preview,
  previewing,
}: {
  releaseCount: number;
  preview: ScoringPreviewDTO | null;
  previewing: boolean;
}): ReactElement => (
  <Section
    title="Prévia"
    subtitle="O que as regras acima baixariam. Download automático pega a primeira linha desta lista."
  >
    <PreviewBody releaseCount={releaseCount} preview={preview} previewing={previewing} />
  </Section>
);

/**
 * The three answers the preview can give, in the order they are trusted: no stored release to
 * score, nothing approved (the automatic download would answer `no_release`), or the table itself.
 */
const PreviewBody = ({
  releaseCount,
  preview,
  previewing,
}: {
  releaseCount: number;
  preview: ScoringPreviewDTO | null;
  previewing: boolean;
}): ReactElement => {
  if (releaseCount === 0) {
    return (
      <EmptyState
        title="Sem lançamentos armazenados"
        description="Atualize a lista de lançamentos desta série primeiro; a prévia precisa de linhas reais para pontuar."
      />
    );
  }
  if (preview === null) {
    return (
      <div className="ui-card-subtitle">
        {previewing ? 'Calculando a prévia…' : 'Edite uma regra para ver a prévia.'}
      </div>
    );
  }
  if (preview.approvedCount === 0) {
    return (
      <EmptyState
        title="Nenhum lançamento aprovado"
        description="Com estas regras nada seria baixado para este episódio: o download automático responderia `no_release`."
      />
    );
  }
  return (
    <DataTable
      ariaLabel="Prévia da pontuação"
      columns={PREVIEW_COLUMNS}
      rows={preview.rows}
      rowKey={(row) => String(row.id)}
    />
  );
};

/** What the active tab draws. The page owns the strip; this owns which panel is mounted. */
export interface ScoringTabBodyProps {
  tab: string;
  groups: readonly ScoringAttributeGroup[];
  profile: FormProfile;
  preview: ScoringPreviewDTO | null;
  previewing: boolean;
  releaseCount: number;
  onWeight: (key: string, value: number) => void;
  onList: (key: ListKey, raw: string) => void;
  onProfile: (patch: Partial<ScoringProfile>) => void;
}

/**
 * One panel at a time, in the tab order the strip names: the other panels are not mounted at all,
 * so a weight edit never re-renders the preview table and the preview request never fires from the
 * attributes tab.
 */
export const ScoringTabBody = ({
  tab,
  groups,
  profile,
  preview,
  previewing,
  releaseCount,
  onWeight,
  onList,
  onProfile,
}: ScoringTabBodyProps): ReactElement => {
  if (tab === 'titles') return <TitlesPanel profile={profile} onChange={onList} />;
  if (tab === 'limits') return <LimitsPanel profile={profile} onChange={onProfile} />;
  if (tab === 'preview') {
    return <PreviewPanel releaseCount={releaseCount} preview={preview} previewing={previewing} />;
  }
  return <AttributesPanel groups={groups} profile={profile} onChange={onWeight} />;
};
