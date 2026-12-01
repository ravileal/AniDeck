/**
 * PT-BR sentences for the validation codes the scoring API answers with (T11.2, T12.3, T14.1).
 *
 * The codes are hierarchical and data-driven — `values:sets:audio:duplicate_value:jpn` names a
 * criterion, a value and the problem — so they are translated by lookup tables rather than by one
 * deeply branching function: adding a code is one entry, and an unknown code is returned verbatim
 * so a rule the api grows after this screen was written is still shown instead of swallowed.
 */

/** Everything a code formatter may need: the split parts, the resolved criterion label. */
interface ErrorContext {
  /** `rest.split(':')` — `[first, second, ...more]` by convention. */
  parts: string[];
  /** PT-BR label of the criterion being validated. */
  label: string;
  /** The value-set name as the api spells it (`seederTiers`, `subtitles`, …). */
  set: string;
}

type Formatter = (context: ErrorContext) => string;

const first = (context: ErrorContext): string => context.parts[0] ?? '';
const second = (context: ErrorContext): string => context.parts[1] ?? '';
const more = (context: ErrorContext): string[] => context.parts.slice(2);

/** PT-BR labels for the criterion ids the api and the page use (set ids and legacy aliases). */
const VALUE_SET_LABELS: Readonly<Record<string, string>> = {
  subtitles: 'Legendas',
  subs: 'Legendas',
  resolutions: 'Resolução',
  resolution: 'Resolução',
  codecs: 'Codec',
  codec: 'Codec',
  sources: 'Fonte',
  source: 'Fonte',
  seederTiers: 'Seeders',
};

/** The label of a criterion: the screen's current set label first, then the historical names. */
const criterionLabel = (id: string, labels: Readonly<Record<string, string>>): string =>
  labels[id] ?? VALUE_SET_LABELS[id] ?? id;

/** Codes that name the whole list, matched on the full remainder. */
const VALUE_SET_EXACT: Readonly<Record<string, Formatter>> = {
  expected_array: ({ label }) => `Os valores de ${label} precisam ser uma lista.`,
  empty: ({ label }) => `A lista de ${label} precisa ter pelo menos um valor.`,
  invalid_rule: ({ label }) => `Há uma entrada inválida em ${label}.`,
  unknown_required: () => 'O valor reservado `unknown` precisa ser o último de Legendas.',
};

/** Codes whose second token names one value of the (legacy) set. */
const VALUE_SET_SECOND: Readonly<Record<string, Formatter>> = {
  max_below_min: (context) =>
    `O máximo do nível ${first(context)} de Seeders precisa ser maior que o mínimo.`,
  max_expected_integer: (context) =>
    `O máximo do nível ${first(context)} de Seeders precisa ser um número inteiro.`,
  max_out_of_range: (context) =>
    `O máximo do nível ${first(context)} de Seeders está fora do intervalo permitido.`,
  invalid_pattern: (context) =>
    `O padrão \`${context.parts.slice(2).join(':')}\` de ${first(context)} em ${context.label} é inválido.`,
  expected_integer: (context) =>
    context.set === 'seederTiers'
      ? `O nível ${first(context)} de Seeders tem um valor que precisa ser um número inteiro.`
      : `O peso de ${first(context)} em ${context.label} precisa ser um número inteiro.`,
  out_of_range: (context) =>
    context.set === 'seederTiers'
      ? `O nível ${first(context)} de Seeders tem um valor fora do intervalo permitido.`
      : `O peso de ${first(context)} em ${context.label} precisa ficar entre -100 e 100.`,
};

/** Codes whose first token names the problem and whose second carries the value id. */
const VALUE_SET_FIRST: Readonly<Record<string, Formatter>> = {
  duplicate_id: (context) => `Já existe um valor \`${second(context)}\` em ${context.label}.`,
  invalid_id: (context) => `O identificador \`${second(context)}\` é inválido em ${context.label}.`,
  duplicate_min: (context) => `Já existe um nível de ${second(context)} seeders.`,
};

/** One `values:<set>:<code>` remainder, or `null` when this module does not know it. */
const valueErrorLabel = (set: string, rest: string): string | null => {
  const context: ErrorContext = {
    parts: rest.split(':'),
    label: VALUE_SET_LABELS[set] ?? set,
    set,
  };
  const exact = VALUE_SET_EXACT[rest];
  if (exact !== undefined) return exact(context);
  const byFirst = VALUE_SET_FIRST[first(context)];
  if (byFirst !== undefined) return byFirst(context);
  const bySecond = VALUE_SET_SECOND[second(context)];
  if (bySecond !== undefined) return bySecond(context);
  return null;
};

/** Codes that name the criteria list as a whole, matched on the first token. */
const CRITERIA_LIST: Readonly<Record<string, Formatter>> = {
  expected_array: () => 'Os critérios precisam ser uma lista.',
  empty: () => 'A lista de critérios precisa ter pelo menos um critério.',
  too_many: () => 'Use no máximo 12 critérios.',
  invalid_set: () => 'Há um critério inválido na lista.',
};

/** Codes whose second token names the criterion (`values:sets:audio:<code>`). */
const CRITERIA_SECOND: Readonly<Record<string, Formatter>> = {
  invalid_id: (context) =>
    more(context).length === 0
      ? `O identificador do critério \`${first(context)}\` é inválido.`
      : `O identificador \`${more(context)[0] ?? ''}\` é inválido em ${context.label}.`,
  duplicate_id: (context) => `Já existe um critério \`${first(context)}\`.`,
  expected_label: (context) => `O critério ${context.label} precisa de um rótulo.`,
  invalid_prefix: (context) =>
    `O prefixo \`${more(context)[0] ?? ''}\` do critério ${context.label} é inválido.`,
  duplicate_prefix: (context) =>
    `O prefixo \`${more(context)[0] ?? ''}\` já está em uso por outro critério.`,
  invalid_source: (context) =>
    `A fonte \`${more(context)[0] ?? ''}\` do critério ${context.label} é inválida: use título ou descrição.`,
  empty: (context) => `O critério ${context.label} precisa de pelo menos um valor.`,
  expected_array: (context) => `Os valores de ${context.label} precisam ser uma lista.`,
  invalid_value: (context) => `Há um valor inválido em ${context.label}.`,
  fallback_must_be_last: (context) =>
    `O valor de reserva de ${context.label} só pode ser o último da lista.`,
  missing_fallback: (context) =>
    `O critério ${context.label} precisa do valor reservado \`unknown\` no fim.`,
  duplicate_value: (context) =>
    `O critério ${context.label} já tem o valor ${more(context)[0] ?? ''}.`,
};

/** Codes whose third token names the value (`values:sets:audio:jpn:<code>`). */
const CRITERIA_VALUE: Readonly<Record<string, Formatter>> = {
  invalid_pattern: (context) =>
    `O padrão \`${more(context).slice(1).join(':')}\` de ${second(context)} em ${context.label} é inválido.`,
  expected_integer: (context) =>
    `O peso de ${second(context)} em ${context.label} precisa ser um número inteiro.`,
  out_of_range: (context) =>
    `O peso de ${second(context)} em ${context.label} precisa ficar entre -100 e 100.`,
  invalid_tokens: (context) =>
    `As marcas de ${second(context)} em ${context.label} precisam ser uma lista.`,
  unknown_token: (context) =>
    `A marca \`${more(context)[1] ?? ''}\` de ${second(context)} em ${context.label} não existe.`,
  duplicate_token: (context) =>
    `A marca \`${more(context)[1] ?? ''}\` está repetida em ${second(context)} (${context.label}).`,
  unexpected_patterns: (context) =>
    `Um critério de descrição não usa padrões: em ${second(context)} (${context.label}) escolha marcas.`,
  unexpected_tokens: (context) =>
    `Um critério de título não usa marcas: em ${second(context)} (${context.label}) escreva um padrão.`,
  expected_tokens: (context) =>
    `Só o último valor de ${context.label} pode ficar sem marca; ${second(context)} precisa de pelo menos uma.`,
};

/** Codes that carry a `-|+` list of specific pattern problems. */
const SETS_PREFIX = 'values:sets:';

/**
 * PT-BR sentence for one T12.3 criterion code (`values:sets:audio:duplicate_value:jpn`, …).
 * `labels` carries the labels the screen is showing, so a criterion the user just added is named
 * the way it appears on the page.
 */
const criteriaErrorLabel = (
  rest: string,
  labels: Readonly<Record<string, string>>,
): string | null => {
  const parts = rest.split(':');
  const context: ErrorContext = { parts, label: '', set: '' };
  const wholeList = CRITERIA_LIST[first(context)];
  if (wholeList !== undefined) return wholeList(context);
  const id = parts[0];
  if (id === undefined) return null;
  const label = criterionLabel(id, labels);
  const key = parts[1];
  if (key === undefined) return null;
  const named: ErrorContext = { parts, label, set: '' };
  const bySecond = CRITERIA_SECOND[key];
  if (bySecond !== undefined) return bySecond(named);
  const byValue = CRITERIA_VALUE[more(named)[0] ?? ''];
  if (byValue !== undefined) return byValue(named);
  return null;
};

const WEIGHT_ERROR = /^weights:([A-Za-z0-9]+):(expected_integer|out_of_range)$/;
const LIST_ERROR =
  /^(required|preferred|rejected|aliases|preferredGroups):(expected_array|invalid_entry)$/;
const VALUE_SET_ERROR = /^values:(subtitles|resolutions|codecs|sources|seederTiers):(.+)$/;

/** `weights:…` and the two scalar rules. */
const weightErrorLabel = (error: string): string | null => {
  const match = WEIGHT_ERROR.exec(error);
  if (match !== null) {
    const [, key, kind] = match;
    return kind === 'expected_integer'
      ? `O peso ${key} precisa ser um número inteiro.`
      : `O peso ${key} precisa ficar entre -100 e 100.`;
  }
  if (error.startsWith('weights:unknown_key:')) {
    return `Peso desconhecido: ${error.slice('weights:unknown_key:'.length)}.`;
  }
  if (error === 'weights:expected_object') return 'Os pesos precisam ser um objeto.';
  if (error === 'preferPtbr:expected_boolean') {
    return '"Preferir PT-BR" precisa ser verdadeiro ou falso.';
  }
  if (error === 'maxSizeGb:expected_positive_number') {
    return 'O tamanho máximo precisa ser um número positivo.';
  }
  return null;
};

/** `values:…` — the criteria list, the legacy value sets and the seeder tiers. */
const valuesErrorLabel = (
  error: string,
  labels: Readonly<Record<string, string>>,
): string | null => {
  if (error === 'values:expected_object') return 'Os valores precisam ser um objeto.';
  if (error.startsWith(SETS_PREFIX)) {
    return criteriaErrorLabel(error.slice(SETS_PREFIX.length), labels);
  }
  const match = VALUE_SET_ERROR.exec(error);
  if (match === null) return null;
  return valueErrorLabel(match[1] ?? '', match[2] ?? '');
};

/** `categories:…` — the Nyaa ids the search may request. */
const categoriesErrorLabel = (error: string): string | null => {
  if (error === 'categories:expected_array') return 'As categorias precisam ser uma lista.';
  if (error.startsWith('categories:invalid:')) {
    return `A categoria \`${error.slice('categories:invalid:'.length)}\` é inválida; use o formato 1_3.`;
  }
  if (error === 'categories:too_many') return 'Use no máximo 10 categorias do Nyaa.';
  return null;
};

/** The five title lists and the alias patterns inside them. */
const listErrorLabel = (error: string): string | null => {
  const match = LIST_ERROR.exec(error);
  if (match !== null) {
    const [, key, kind] = match;
    return kind === 'expected_array'
      ? `A lista ${key} precisa ser uma lista.`
      : `A lista ${key} tem uma entrada inválida.`;
  }
  if (error.startsWith('aliases:invalid_pattern:')) {
    return `Padrão de título inválido: ${error.slice('aliases:invalid_pattern:'.length)}.`;
  }
  return null;
};

/**
 * PT-BR sentence for one API validation code. Unknown codes are returned verbatim, so a rule added
 * after this screen was written is still shown instead of being swallowed. `labels` maps criterion
 * ids to the labels on screen, so a new criterion is named the way the user wrote it.
 */
export const scoringErrorLabel = (
  error: string,
  labels: Readonly<Record<string, string>> = {},
): string => {
  const translated =
    weightErrorLabel(error) ??
    valuesErrorLabel(error, labels) ??
    categoriesErrorLabel(error) ??
    listErrorLabel(error);
  return translated ?? error;
};
