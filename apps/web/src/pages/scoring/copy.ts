import type { ScoringDTO, ScoringProfile, ScoringProfileSource } from '../../api/scoring';
import { ScoringRequestError, scoringErrorLabel } from '../../api/scoring';

/**
 * The words the per-series rules screen prints, kept out of the component so the tab strip, the
 * list order and the subtitle cannot drift from the tests that assert them.
 */

/** The five title lists, in the order the API documents them. */
export const LIST_FIELDS: readonly {
  key: 'required' | 'preferred' | 'rejected' | 'aliases' | 'preferredGroups';
  label: string;
  explanation: string;
}[] = [
  {
    key: 'required',
    label: 'Obrigatórios',
    explanation:
      'Substrings do título que precisam estar presentes; se faltar qualquer uma, o lançamento é rejeitado.',
  },
  {
    key: 'preferred',
    label: 'Preferidos',
    explanation: 'Substrings do título que somam pontos sem bloquear o lançamento.',
  },
  {
    key: 'rejected',
    label: 'Descartados',
    explanation: 'Substrings do título que rejeitam o lançamento, qualquer que seja a pontuação.',
  },
  {
    key: 'aliases',
    label: 'Apelidos do título',
    explanation:
      'Padrões do título (texto literal, curinga ou /regex/) que o lançamento precisa casar; vazio libera qualquer título.',
  },
  {
    key: 'preferredGroups',
    label: 'Grupos preferidos',
    explanation: 'Nome exato do grupo de lançamento (token inteiro) que ganha o bônus de grupo.',
  },
];

/** One of the five list keys, as the panels and the form both name it. */
export type ListKey = (typeof LIST_FIELDS)[number]['key'];

/**
 * What each fixed attribute group actually scores — the tab shows the weights, this says why.
 * The keys are data (a criterion added on `/scoring` is not listed here), so {@link groupSubtitle}
 * falls back to one generic sentence instead of hiding the new block.
 */
const GROUP_SUBTITLES: Readonly<Record<string, string>> = {
  subs: 'O que as legendas do lançamento trazem: PT-BR soma, inglês pode perder pontos.',
  resolution: 'A resolução do vídeo, do 2160p ao 480p.',
  codec: 'O codec de vídeo do arquivo (AV1, H.265 ou H.264).',
  source: 'De onde o lançamento veio: BD, WEB, TV ou DVD.',
  seeders: 'Quantos seeders o torrent tinha no momento da busca.',
  trusted: 'Lançamentos de grupos marcados como confiáveis.',
  category: 'A categoria do lançamento no indexador, em inglês ou não.',
  size: 'Bônus por caber no limite de tamanho e a perda por ultrapassá-lo.',
  group: 'Bônus por lançamento do grupo preferido.',
};

const GENERIC_GROUP_SUBTITLE =
  'O que o título bruto revela sobre este critério; o primeiro valor que casar vale os pontos.';

export const groupSubtitle = (key: string): string =>
  GROUP_SUBTITLES[key] ?? GENERIC_GROUP_SUBTITLE;

export const TABS = [
  { id: 'attributes', label: '1. Atributos' },
  { id: 'titles', label: '2. Títulos' },
  { id: 'limits', label: '3. Tamanho e idioma' },
  { id: 'preview', label: '4. Prévia' },
] as const;

export type TabId = (typeof TABS)[number]['id'];

export const tabLabelOf = (id: TabId): string => TABS.find((item) => item.id === id)?.label ?? id;

export const countLabel = (count: number): string =>
  count === 1 ? '1 lançamento' : `${count} lançamentos`;

/** Every validation string a failed call carries, each already translated to PT-BR. */
export const errorList = (error: unknown): string[] => {
  if (error instanceof ScoringRequestError) {
    return error.errors.map((entry) => scoringErrorLabel(entry));
  }
  return [error instanceof Error ? error.message : 'Não foi possível concluir a ação.'];
};

/** The weight map is editable in place, so the form type says so explicitly. */
export interface FormProfile extends ScoringProfile {
  weights: ScoringProfile['weights'];
}

const SOURCE_TITLES: Record<ScoringProfileSource, string> = {
  series: 'Esta série tem regras próprias',
  global: 'Usando as regras globais',
  defaults: 'Usando as regras padrão',
};

const SOURCE_DESCRIPTIONS: Record<ScoringProfileSource, string> = {
  series:
    'As regras abaixo substituem as globais só nesta série; o que não foi alterado continua vindo do perfil global.',
  global: 'Esta série segue o perfil global; qualquer alteração aqui cria um perfil próprio.',
  defaults:
    'Nenhum perfil global foi salvo: esta série segue os padrões do sistema até alguém editar as regras globais.',
};

export const sourceTitle = (source: ScoringProfileSource): string => SOURCE_TITLES[source];

export const sourceDescription = (source: ScoringProfileSource): string =>
  SOURCE_DESCRIPTIONS[source];

/** Where the numbers come from, in one sentence, for the header's second line. */
const sourceLine = (data: ScoringDTO): string => {
  if (data.source === 'series') return 'Perfil próprio salvo para esta série.';
  if (data.source === 'global') return 'Usando as regras globais.';
  if (data.source === 'defaults') return 'Usando o padrão do sistema.';
  return data.stored ? 'Perfil próprio salvo para esta série.' : 'Usando o padrão do sistema.';
};

/** The header subtitle: how much the preview has to chew on, where the rules come from, dirty. */
export const pageSubtitle = (data: ScoringDTO, dirty: boolean): string => {
  const releases =
    data.releaseCount === 1
      ? '1 lançamento armazenado alimenta a prévia.'
      : `${data.releaseCount} lançamentos armazenados alimentam a prévia.`;
  return [releases, sourceLine(data), ...(dirty ? ['Há alterações não salvas.'] : [])].join(' ');
};
