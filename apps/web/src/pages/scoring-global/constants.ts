import type { AttributeRule } from '../../api/scoring';

/** The preview re-scores stored rows of one series, debounced over every edit. */
export const PREVIEW_DEBOUNCE_MS = 400;

/** The header tabs of the one global rules screen, in reading order. */
export const TABS = [
  { id: 'values', label: '1. Valores' },
  { id: 'search', label: '2. Busca' },
  { id: 'titles', label: '3. Títulos' },
  { id: 'preview', label: '4. Prévia' },
] as const;

export type TabId = (typeof TABS)[number]['id'];

/**
 * The one sentence every criterion section carries (T12.3 asks for no per-criterion copy): the
 * first value whose patterns match the raw title wins and its weight is the points. Nothing blocks
 * a value on its own — the total above zero is what makes a release downloadable (T13.8).
 */
export const SECTION_SUBTITLE =
  'A ordem é a regra: o primeiro valor que casar com o título bruto vale os pontos do seu peso. ' +
  'Só é baixado o lançamento com pontuação acima de zero: para nunca querer um valor, dê a ele um ' +
  'peso bem negativo.';

/** The seeders card reads the other source, so it explains its own evaluator. */
export const SEEDER_SUBTITLE =
  'A ordem é a regra: a primeira faixa que contiver a contagem de seeders vale os pontos do seu peso. ' +
  'Máximo 0 deixa a faixa aberta (50 ou mais).';

/** The screen names the source on every card and asks for it when a rule is added. */
export const SOURCE_LABELS: Record<'title' | 'description' | 'seeders', string> = {
  title: 'Título do torrent',
  description: 'Descrição do torrent',
  seeders: 'Seeders do torrent',
};

export const SOURCE_HINTS: Record<'title' | 'description' | 'seeders', string> = {
  title:
    'Lido do nome publicado no indexador: o avaliador é um padrão (texto, curinga ou /regex/).',
  description:
    'Lido da página do torrent, só para o lançamento que o título não decidiu: o avaliador é uma marca embutida (idioma, hardsub/softsub), nunca um padrão do usuário.',
  seeders: 'Lido dos metadados do torrent: o avaliador é uma faixa numérica, com mínimo e máximo.',
};

/**
 * The values a new description criterion starts with (T14.1), ready to score: the languages the
 * page states, priced like the title criterion, and `raw` at -100 because a page that says "sem
 * legenda" settles what the title could not.
 */
export const DESCRIPTION_PRESET: readonly AttributeRule[] = [
  { id: 'ptbr', label: 'PT-BR', patterns: [], tokens: ['ptbr'], weight: 12 },
  { id: 'multi', label: 'Multi', patterns: [], tokens: ['multi'], weight: 10 },
  { id: 'raw', label: 'Raw', patterns: [], tokens: ['raw'], weight: -100 },
  { id: 'eng', label: 'Inglês', patterns: [], tokens: ['eng'], weight: 4 },
  { id: 'unknown', label: 'Sem sinal', patterns: [], weight: 0 },
];

/** Column widths shared by a card's rows, so every card reads the same way. */
export const VALUE_COLUMNS = {
  label: '1 1 180px',
  weight: '0 0 92px',
} as const;

export const SEEDER_COLUMNS = { band: '1 1 260px', weight: '0 0 92px' } as const;

/** The reserved subtitle fallback; the only criterion with a mandatory last value (T12.1). */
export const SUBS_SET_ID = 'subs';

export const FALLBACK_NOTE =
  'O último valor, sem padrões, é o valor de reserva: não pode ser removido nem renomeado.';

/** Description criteria say where they read and what a mark is; title ones keep the one sentence. */
export const DESCRIPTION_SUBTITLE =
  'Lido da página do torrent, só quando o título não decide: um valor casa por marca embutida ' +
  '(PT-BR, Multi, Raw, Hardsub, Softsub), uma requisição por lançamento sem sinal no título.';

/** The four title criteria, in the order the titles tab lists them. */
export const TITLE_FIELDS: readonly {
  key: 'required' | 'preferred' | 'rejected' | 'aliases';
  label: string;
  explanation: string;
  addLabel: string;
}[] = [
  {
    key: 'required',
    label: 'Obrigatórios',
    explanation:
      'Substrings do título bruto que precisam aparecer; se faltar qualquer uma, o lançamento é rejeitado.',
    addLabel: 'Adicionar obrigatório',
  },
  {
    key: 'preferred',
    label: 'Preferidos',
    explanation: 'Substrings do título bruto que somam pontos sem bloquear o lançamento.',
    addLabel: 'Adicionar preferido',
  },
  {
    key: 'rejected',
    label: 'Descartados',
    explanation:
      'Substrings do título bruto que rejeitam o lançamento, qualquer que seja a pontuação.',
    addLabel: 'Adicionar descartado',
  },
  {
    key: 'aliases',
    label: 'Apelidos do título',
    explanation:
      'Padrões do título (texto literal, curinga ou /regex/) que o lançamento precisa casar; vazio libera qualquer título.',
    addLabel: 'Adicionar apelido',
  },
] as const;
