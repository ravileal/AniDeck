import { scoringErrorLabel, ScoringRequestError, valueSetsOf } from '../../api/scoring';
import type { AttributeRule, AttributeSet, ScoringProfile } from '../../api/scoring';
import {
  DESCRIPTION_SUBTITLE,
  FALLBACK_NOTE,
  SECTION_SUBTITLE,
  SUBS_SET_ID,
  TABS,
} from './constants';
import type { TabId } from './constants';

export const tabLabelOf = (id: TabId): string => TABS.find((item) => item.id === id)?.label ?? id;

/** Description criteria say where they read; the reserved fallback adds its own sentence. */
export const subtitleOf = (set: AttributeSet): string => {
  const base = set.source === 'description' ? DESCRIPTION_SUBTITLE : SECTION_SUBTITLE;
  return set.id === SUBS_SET_ID || set.source === 'description' ? `${base} ${FALLBACK_NOTE}` : base;
};

/** The count the collapsed header of a criterion shows: `1 regra`, `5 regras`. */
export const ruleCountLabel = (count: number): string =>
  `${count} ${count === 1 ? 'regra' : 'regras'}`;

/** The page subtitle: where the profile came from, plus the unsaved-changes warning. */
export const pageSubtitle = (stored: boolean, dirty: boolean): string =>
  [
    stored
      ? 'Perfil global salvo; as séries sem regras próprias seguem esta lista.'
      : 'Usando o padrão do sistema.',
    ...(dirty ? ['Há alterações não salvas.'] : []),
  ].join(' ');

/** The legend above a criterion's rows, naming the columns in reading order. */
export const legendLinesOf = (set: AttributeSet): readonly string[] =>
  set.source === 'description'
    ? ['Rótulo · Peso', 'Marcas da descrição']
    : ['Rótulo · Peso', 'Padrões do título'];

/** The row's visible name: its label, its id, or `valor N` when it has neither yet. */
export const valueDisplayName = (rule: AttributeRule, index: number): string => {
  const name = rule.label !== undefined && rule.label !== '' ? rule.label : rule.id;
  return name !== '' ? name : `valor ${index + 1}`;
};

/** Every validation error of a request, in PT-BR; a plain failure becomes its own message. */
export const errorList = (
  error: unknown,
  labels: Readonly<Record<string, string>> = {},
): string[] => {
  if (error instanceof ScoringRequestError) {
    return error.errors.map((entry) => scoringErrorLabel(entry, labels));
  }
  return [error instanceof Error ? error.message : 'Não foi possível concluir a ação.'];
};

/** Criterion id → the label on screen, so a validation error names the new criterion correctly. */
export const criteriaLabelsOf = (profile: ScoringProfile | null): Record<string, string> => {
  const labels: Record<string, string> = {};
  if (profile !== null) {
    for (const set of valueSetsOf(profile).sets) labels[set.id] = set.label;
  }
  return labels;
};
