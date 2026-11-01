import { API_BASE, withQuery } from './client';
import type { RequestOptions } from './client';

/**
 * Scoring rules data access (tasks T9.11, T11.3).
 *
 * Two scopes share one contract: the one global profile every series inherits
 * (`/api/v1/scoring`) and the per-series editor (`/api/v1/series/:id/scoring`).
 *
 * The shared `client.ts` normalises every failure into an `ApiError` but keeps only a message; the
 * rules screens must show *every* validation error the API returned, so this module keeps the
 * `errors` array of a `400` intact and the pages render one line per entry (translated to PT-BR).
 */

/** One configurable value of a release attribute (T11.1). */
export interface AttributeRule {
  /** Stable id used in `ParsedRelease` and in the reason strings (`subs:ptbr`). */
  id: string;
  /** PT-BR label for the screen; `id` when omitted. */
  label?: string;
  /** Title patterns (substring, glob or `/regex/`); empty means "the fallback value". */
  patterns: string[];
  /** Points this value adds (or removes). */
  weight: number;
}

/** One seeder threshold and the points a release reaching it earns. */
export interface SeederTierRule {
  minSeeders: number;
  weight: number;
}

/** The five ordered value sets the scorer reads. */
export interface ScoringValueSets {
  subtitles: AttributeRule[];
  resolutions: AttributeRule[];
  codecs: AttributeRule[];
  sources: AttributeRule[];
  seederTiers: SeederTierRule[];
}

export type ValueSetName = 'subtitles' | 'resolutions' | 'codecs' | 'sources';

/**
 * The default weight keys. The scorer reads `ScoringWeights` as an open record (one key per value
 * of the active sets), so these names are compile-time conveniences for the pre-T11.4 series page,
 * not a closed list.
 */
export type WeightKey =
  | 'subsPtbr'
  | 'subsMulti'
  | 'subsUnknown'
  | 'subsRaw'
  | 'subsEng'
  | 'res2160p'
  | 'res1080p'
  | 'res720p'
  | 'res480p'
  | 'codecAv1'
  | 'codecH265'
  | 'codecH264'
  | 'sourceBd'
  | 'sourceWeb'
  | 'sourceTv'
  | 'sourceDvd'
  | 'seeders50'
  | 'seeders10'
  | 'seeders1'
  | 'trusted'
  | 'categoryEnglish'
  | 'categoryNonEnglish'
  | 'preferredGroup'
  | 'preferredTerm'
  | 'sizeWithinLimit'
  | 'sizeOverLimit'
  | 'titleMatch'
  | 'episodeMatch'
  | 'episodePack'
  | 'seasonMatch'
  | 'seasonMismatch';

/**
 * Every point value the scorer can add or remove. The keys are data now (one per value of the
 * active sets plus the fixed signals), so the API — not a hardcoded map — names them.
 *
 * `Record<WeightKey, number>` is the compatibility half: the pre-T11.4 series screen indexes the
 * record with a `WeightKey` and must not see `number | undefined`. T11.4 removes the last such
 * caller and this intersection collapses back to `Record<string, number>`.
 */
export type ScoringWeights = Record<string, number> & Record<WeightKey, number>;

export interface ScoringProfile {
  required: string[];
  preferred: string[];
  rejected: string[];
  aliases: string[];
  preferPtbr: boolean;
  preferredGroups: string[];
  maxSizeGb?: number;
  /**
   * Required on every API answer (T11.2). Optional in this type for the fixtures and the old
   * per-series screen that predate the value sets; the global screen always normalises it.
   */
  values?: ScoringValueSets;
  /** Nyaa category ids the search may request; required on every API answer. */
  categories?: string[];
  weights: ScoringWeights;
}

export type ScoringProfilePatch = Partial<Omit<ScoringProfile, 'weights' | 'values'>> & {
  weights?: Partial<ScoringWeights>;
  values?: Partial<ScoringValueSets>;
};

export interface ScoringAttributeValue {
  value: string;
  label: string;
  count: number;
  weight: number;
  /** The weight key the screenshot edits (`subsPtbr`, `res1080p`, …), `null` for fixed signals. */
  key?: string | null;
}

export type ScoringAttributeKey =
  | 'subs'
  | 'resolution'
  | 'codec'
  | 'source'
  | 'seeders'
  | 'trusted'
  | 'category'
  | 'size'
  | 'group';

export interface ScoringAttributeGroup {
  /**
   * Attribute signal. T11.2 answers a string because the value sets are data; typed as the default
   * signal union only for the pre-T11.4 series screen. New code reads `values[].key`.
   */
  key: ScoringAttributeKey;
  label: string;
  values: ScoringAttributeValue[];
}

/** Where the effective profile came from: a series override, the global row or the defaults. */
export type ScoringProfileSource = 'series' | 'global' | 'defaults';

export interface ScoringDTO {
  /** The series scope, or `null` for the one global profile. */
  seriesId: number | null;
  /** Present on every T11.2 answer; optional for pre-T11.2 fixtures. */
  source?: ScoringProfileSource;
  profile: ScoringProfile;
  defaults: ScoringProfile;
  stored: boolean;
  attributes: ScoringAttributeGroup[];
  releaseCount: number;
}

export type ReleaseVerdict = 'accepted' | 'rejected' | 'unsure';

export interface ScoringPreviewRow {
  id: number;
  title: string;
  oldScore: number;
  newScore: number;
  oldVerdict: ReleaseVerdict;
  newVerdict: ReleaseVerdict;
  reasons: string[];
}

export interface ScoringPreviewDTO {
  releaseCount: number;
  changedScore: number;
  changedVerdict: number;
  rows: ScoringPreviewRow[];
}

/** A failed scoring call; `errors` keeps every validation string the API sent. */
export class ScoringRequestError extends Error {
  readonly status: number;
  readonly code: string;
  readonly errors: string[];

  constructor(status: number, code: string, errors: string[]) {
    super(errors.join('; '));
    this.name = 'ScoringRequestError';
    this.status = status;
    this.code = code;
    this.errors = errors;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const stringsOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/** Every human-readable string a Nest error body carries, without duplicates. */
const errorsFromBody = (body: unknown, status: number): string[] => {
  if (isRecord(body)) {
    const collected = [
      ...stringsOf(body['errors']),
      ...stringsOf(body['message']),
      ...(typeof body['message'] === 'string' ? [body['message']] : []),
    ];
    if (collected.length > 0) return [...new Set(collected)];
    if (typeof body['error'] === 'string' && body['error'] !== '') return [body['error']];
  }
  if (typeof body === 'string' && body !== '') return [body];
  return [`Falha na requisição (${status})`];
};

const codeFromBody = (body: unknown): string =>
  isRecord(body) && typeof body['error'] === 'string' ? body['error'] : 'scoring_error';

const readBody = async (response: Response): Promise<unknown> => {
  const text = await response.text();
  if (text.trim() === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
};

const send = async <T>(
  path: string,
  init: RequestInit = {},
  options: RequestOptions = {},
): Promise<T> => {
  const headers = new Headers(options.headers);
  if (!headers.has('accept')) headers.set('accept', 'application/json');
  if (init.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...options,
      ...init,
      headers,
    });
  } catch {
    throw new ScoringRequestError(0, 'network', [
      'Não foi possível falar com o servidor. Tente novamente.',
    ]);
  }

  const body = await readBody(response);
  if (!response.ok) {
    throw new ScoringRequestError(
      response.status,
      codeFromBody(body),
      errorsFromBody(body, response.status),
    );
  }
  return body as T;
};

const scoringPath = (seriesId: number): string =>
  `/api/v1/series/${encodeURIComponent(String(seriesId))}/scoring`;

const GLOBAL_SCORING_PATH = '/api/v1/scoring';

/** `GET /api/v1/scoring` — the one profile every series inherits (T11.2). */
export const fetchGlobalScoring = (options: RequestOptions = {}): Promise<ScoringDTO> =>
  send<ScoringDTO>(GLOBAL_SCORING_PATH, {}, options);

/** `PATCH /api/v1/scoring` — persists only the keys and sets the body names. */
export const saveGlobalScoring = (
  patch: ScoringProfilePatch,
  options: RequestOptions = {},
): Promise<ScoringDTO> =>
  send<ScoringDTO>(GLOBAL_SCORING_PATH, { method: 'PATCH', body: JSON.stringify(patch) }, options);

/** `DELETE /api/v1/scoring` — back to the app defaults; answers `204`, so load them after. */
export const resetGlobalScoring = (options: RequestOptions = {}): Promise<void> =>
  send<void>(GLOBAL_SCORING_PATH, { method: 'DELETE' }, options);

/**
 * `POST /api/v1/scoring/preview` — re-scores one series' stored rows with `profile` over its
 * effective rules. Persists nothing; the series id is part of the body because the global profile
 * itself has no releases to measure against.
 */
export const previewGlobalScoring = (
  seriesId: number,
  profile: ScoringProfile,
  options: RequestOptions = {},
): Promise<ScoringPreviewDTO> =>
  send<ScoringPreviewDTO>(
    `${GLOBAL_SCORING_PATH}/preview`,
    { method: 'POST', body: JSON.stringify({ seriesId, profile }) },
    options,
  );

/** `GET /api/v1/series/:id/scoring` — effective profile, defaults and counted attributes. */
export const fetchScoring = (seriesId: number, options: RequestOptions = {}): Promise<ScoringDTO> =>
  send<ScoringDTO>(scoringPath(seriesId), {}, options);

/** `PATCH /api/v1/series/:id/scoring` — persists the keys the body names. */
export const saveScoring = (
  seriesId: number,
  patch: ScoringProfilePatch,
  options: RequestOptions = {},
): Promise<ScoringDTO> =>
  send<ScoringDTO>(
    scoringPath(seriesId),
    { method: 'PATCH', body: JSON.stringify(patch) },
    options,
  );

/** `POST /api/v1/series/:id/scoring/preview` — re-scores stored rows, persists nothing. */
export const previewScoring = (
  seriesId: number,
  patch: ScoringProfilePatch,
  query: { season?: number; episode?: number } = {},
  options: RequestOptions = {},
): Promise<ScoringPreviewDTO> =>
  send<ScoringPreviewDTO>(
    withQuery(`${scoringPath(seriesId)}/preview`, { ...query }),
    { method: 'POST', body: JSON.stringify(patch) },
    options,
  );

/**
 * Which weight key a value of a set edits. The API derives the same key with `signalWeightKey`
 * (`subs/ptbr → subsPtbr`, `source/BD → sourceBd`); the screen needs it locally for rows the API
 * has not seen yet (a value the user just added).
 */
export const scoringWeightKey = (set: ValueSetName, id: string): string | null => {
  if (id.trim() === '') return null;
  const capitalized = id.slice(0, 1).toUpperCase() + id.slice(1).toLowerCase();
  switch (set) {
    case 'subtitles':
      return `subs${capitalized}`;
    case 'resolutions':
      return `res${id}`;
    case 'codecs':
      return `codec${capitalized}`;
    case 'sources':
      return `source${capitalized}`;
  }
};

/** `50` → `seeders50`. */
export const seederWeightKey = (minSeeders: number): string => `seeders${minSeeders}`;

/**
 * @deprecated Compatibility shim for the pre-T11.4 series screen. The attribute table now carries
 * `value.key` from the API; new code reads that instead of this hardcoded map.
 */
const WEIGHT_KEYS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  subs: {
    ptbr: 'subsPtbr',
    multi: 'subsMulti',
    unknown: 'subsUnknown',
    raw: 'subsRaw',
    eng: 'subsEng',
  },
  resolution: {
    '2160p': 'res2160p',
    '1080p': 'res1080p',
    '720p': 'res720p',
    '480p': 'res480p',
  },
  codec: { av1: 'codecAv1', h265: 'codecH265', h264: 'codecH264' },
  source: { BD: 'sourceBd', WEB: 'sourceWeb', TV: 'sourceTv', DVD: 'sourceDvd' },
  seeders: { '50': 'seeders50', '10': 'seeders10', '1': 'seeders1' },
  trusted: { true: 'trusted' },
  category: { english: 'categoryEnglish', non_english: 'categoryNonEnglish' },
  size: { within: 'sizeWithinLimit', over: 'sizeOverLimit' },
  group: {},
};

/** @deprecated See {@link WEIGHT_KEYS}; use `attribute.value.key` from the API. */
export const weightKeyFor = (group: string, value: string): WeightKey | null => {
  if (group === 'group') return 'preferredGroup';
  return (WEIGHT_KEYS[group]?.[value] as WeightKey | undefined) ?? null;
};

const LISTS = ['required', 'preferred', 'rejected', 'aliases', 'preferredGroups'] as const;

const sameList = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((entry, index) => entry === right[index]);

const VALUE_SET_NAMES: readonly (keyof ScoringValueSets)[] = [
  'subtitles',
  'resolutions',
  'codecs',
  'sources',
  'seederTiers',
];

/** Deep-enough equality for the five ordered value sets (plain JSON by construction). */
const sameValueSet = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

/** The complete value sets, using empty ones when a pre-T11.2 fixture omits them. */
export const valueSetsOf = (profile: ScoringProfile): ScoringValueSets =>
  profile.values ?? { subtitles: [], resolutions: [], codecs: [], sources: [], seederTiers: [] };

/** The configured Nyaa categories, empty when a pre-T11.2 fixture omits them. */
export const categoriesOf = (profile: ScoringProfile): string[] => profile.categories ?? [];

/**
 * The PATCH body for a rules screen: only keys whose value differs from the last saved profile,
 * with `weights` carrying only the changed numbers and one changed set sent whole. `{}` means
 * "nothing to save".
 */
export const profilePatch = (
  saved: ScoringProfile,
  current: ScoringProfile,
): ScoringProfilePatch => {
  const patch: ScoringProfilePatch = {};

  for (const key of LISTS) {
    if (!sameList(saved[key], current[key])) patch[key] = [...current[key]];
  }
  if (saved.preferPtbr !== current.preferPtbr) patch.preferPtbr = current.preferPtbr;
  if (saved.maxSizeGb !== current.maxSizeGb) patch.maxSizeGb = current.maxSizeGb;

  if (!sameList(categoriesOf(saved), categoriesOf(current))) {
    patch.categories = [...categoriesOf(current)];
  }

  const savedValues = valueSetsOf(saved);
  const currentValues = valueSetsOf(current);
  const values: Partial<ScoringValueSets> = {};
  for (const name of VALUE_SET_NAMES) {
    if (!sameValueSet(savedValues[name], currentValues[name])) {
      (values as Record<string, unknown>)[name] = currentValues[name];
    }
  }
  if (Object.keys(values).length > 0) patch.values = values;

  const weights: Partial<ScoringWeights> = {};
  for (const key of Object.keys(current.weights)) {
    if (saved.weights[key] !== current.weights[key]) weights[key] = current.weights[key];
  }
  if (Object.keys(weights).length > 0) patch.weights = weights;

  return patch;
};

/** Strip blank lines before sending a list to the API. */
export const cleanList = (values: readonly string[]): string[] =>
  values.map((value) => value.trim()).filter((value) => value !== '');

const cleanRules = (rules: readonly AttributeRule[]): AttributeRule[] =>
  rules.map((rule) => {
    const label = rule.label?.trim();
    return {
      id: rule.id.trim(),
      ...(label !== undefined && label !== '' ? { label } : {}),
      patterns: cleanList(rule.patterns),
      weight: rule.weight,
    };
  });

const cleanValueSets = (values: ScoringValueSets): ScoringValueSets => ({
  subtitles: cleanRules(values.subtitles),
  resolutions: cleanRules(values.resolutions),
  codecs: cleanRules(values.codecs),
  sources: cleanRules(values.sources),
  seederTiers: values.seederTiers.map((tier) => ({
    minSeeders: tier.minSeeders,
    weight: tier.weight,
  })),
});

/** A form profile with every list trimmed and de-blanked, ready for PATCH/preview. */
export const cleanProfile = (profile: ScoringProfile): ScoringProfile => {
  const cleaned: ScoringProfile = {
    ...profile,
    required: cleanList(profile.required),
    preferred: cleanList(profile.preferred),
    rejected: cleanList(profile.rejected),
    aliases: cleanList(profile.aliases),
    preferredGroups: cleanList(profile.preferredGroups),
    weights: { ...profile.weights },
  };
  if (profile.values !== undefined) cleaned.values = cleanValueSets(profile.values);
  if (profile.categories !== undefined) cleaned.categories = cleanList(profile.categories);
  return cleaned;
};

const WEIGHT_ERROR = /^weights:([A-Za-z0-9]+):(expected_integer|out_of_range)$/;
const LIST_ERROR =
  /^(required|preferred|rejected|aliases|preferredGroups):(expected_array|invalid_entry)$/;

const VALUE_SET_LABELS: Readonly<Record<string, string>> = {
  subtitles: 'Legendas',
  resolutions: 'Resolução',
  codecs: 'Codec',
  sources: 'Fonte',
  seederTiers: 'Seeders',
};

const VALUE_SET_ERROR = /^values:(subtitles|resolutions|codecs|sources|seederTiers):(.+)$/;

const valueErrorLabel = (set: string, rest: string): string | null => {
  const label = VALUE_SET_LABELS[set] ?? set;
  if (rest === 'expected_array') return `Os valores de ${label} precisam ser uma lista.`;
  if (rest === 'empty') return `A lista de ${label} precisa ter pelo menos um valor.`;
  if (rest === 'invalid_rule') return `Há uma entrada inválida em ${label}.`;
  if (rest === 'unknown_required') {
    return 'O valor reservado `unknown` precisa ser o último de Legendas.';
  }

  const parts = rest.split(':');
  const [first, second] = parts;
  if (first === 'duplicate_id') {
    return `Já existe um valor \`${parts[1] ?? ''}\` em ${label}.`;
  }
  if (first === 'invalid_id') {
    return `O identificador \`${parts[1] ?? ''}\` é inválido em ${label}.`;
  }
  if (first === 'duplicate_min') {
    return `Já existe um nível de ${parts[1] ?? ''} seeders.`;
  }
  if (second === 'invalid_pattern') {
    return `O padrão \`${parts.slice(2).join(':')}\` de ${first ?? ''} em ${label} é inválido.`;
  }
  if (second === 'expected_integer') {
    return set === 'seederTiers'
      ? `O nível ${first ?? ''} de Seeders tem um valor que precisa ser um número inteiro.`
      : `O peso de ${first ?? ''} em ${label} precisa ser um número inteiro.`;
  }
  if (second === 'out_of_range') {
    return set === 'seederTiers'
      ? `O nível ${first ?? ''} de Seeders tem um valor fora do intervalo permitido.`
      : `O peso de ${first ?? ''} em ${label} precisa ficar entre -100 e 100.`;
  }
  return null;
};

/**
 * PT-BR sentence for one API validation code. Unknown codes are returned verbatim, so a rule added
 * after this screen was written is still shown instead of being swallowed.
 */
export const scoringErrorLabel = (error: string): string => {
  const weightMatch = WEIGHT_ERROR.exec(error);
  if (weightMatch !== null) {
    const [, key, kind] = weightMatch;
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

  if (error === 'values:expected_object') return 'Os valores precisam ser um objeto.';
  const valueMatch = VALUE_SET_ERROR.exec(error);
  if (valueMatch !== null) {
    const [, set, rest] = valueMatch;
    const translated = valueErrorLabel(set ?? '', rest ?? '');
    if (translated !== null) return translated;
  }

  if (error === 'categories:expected_array') return 'As categorias precisam ser uma lista.';
  if (error.startsWith('categories:invalid:')) {
    return `A categoria \`${error.slice('categories:invalid:'.length)}\` é inválida; use o formato 1_3.`;
  }
  if (error === 'categories:too_many') return 'Use no máximo 10 categorias do Nyaa.';

  const listMatch = LIST_ERROR.exec(error);
  if (listMatch !== null) {
    const [, key, kind] = listMatch;
    return kind === 'expected_array'
      ? `A lista ${key} precisa ser uma lista.`
      : `A lista ${key} tem uma entrada inválida.`;
  }
  if (error.startsWith('aliases:invalid_pattern:')) {
    return `Padrão de título inválido: ${error.slice('aliases:invalid_pattern:'.length)}.`;
  }
  return error;
};
