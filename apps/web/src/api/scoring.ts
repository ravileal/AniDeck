import { API_BASE, withQuery } from './client';
import type { RequestOptions } from './client';

/**
 * Scoring rules data access (tasks T9.11, T11.3, T11.4, T12.3).
 *
 * Two scopes share one contract: the one global profile every series inherits
 * (`/api/v1/scoring`) and the per-series override (`/api/v1/series/:id/scoring`). A series only
 * names the keys it changes: `values` and `categories` live in the global profile, so a series
 * patch is always a diff of lists, the size/language rules and the weights.
 *
 * T12.3: a criterion (`AttributeSet`) is data too. `values.sets` is the ordered list the api
 * validates and answers, so the screen adds and removes a whole criterion instead of only editing
 * the four historical ones. The pre-T12.1 `{subtitles, resolutions, codecs, sources}` payload is
 * still accepted by {@link valueSetsOf} so a stale cached answer keeps rendering.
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
  /**
   * Built-in tokens a **description** criterion looks for (T14.1). Never free text: the screen only
   * offers {@link DESCRIPTION_TOKENS}, because nobody should be writing regex against release notes.
   */
  tokens?: string[];
  /** Points this value adds (or removes). */
  weight: number;
}

/** Where a criterion reads its value from (T14.1): the feed title or the torrent's own page. */
export type AttributeSource = 'title' | 'description';

/**
 * The closed vocabulary of a description criterion, as the screen offers it. The api owns the
 * regexes; this list only names them, so an unknown token is a validation error and never a rule
 * the page invented.
 */
export const DESCRIPTION_TOKENS: readonly { id: string; label: string }[] = [
  { id: 'ptbr', label: 'PT-BR' },
  { id: 'eng', label: 'Inglês' },
  { id: 'multi', label: 'Multi' },
  { id: 'raw', label: 'Raw (sem legenda)' },
  { id: 'hardsub', label: 'Hardsub (embutida)' },
  { id: 'softsub', label: 'Softsub (solta)' },
];

/** One seeder band: the counts it contains and the points a release inside it earns. */
export interface SeederTierRule {
  minSeeders: number;
  /** Highest count the band contains; absent means open-ended (`50+`). */
  maxSeeders?: number;
  weight: number;
}

/** One criterion: an ordered list of values plus the prefix its weight keys share (T12.3). */
export interface AttributeSet {
  /** Stable set id, used in `ParsedRelease.attributes` and in the reasons (`audio:jpn`). */
  id: string;
  /** PT-BR section title on the rules screens (`Legendas`, `Resolução`, …). */
  label: string;
  /** Prefix of every weight key of this set; defaults to `id`. */
  keyPrefix?: string;
  /** Where the criterion reads from; absent means `title` (T14.1). */
  source?: AttributeSource;
  /**
   * Ordered values; the first match wins and a value with no patterns (and no tokens) is the
   * fallback. A `description` criterion's matcher is its `tokens`, a `title` one's is `patterns`.
   */
  values: AttributeRule[];
}

/** The ordered criteria and the seeder tiers the scorer reads (T12.1). */
export interface ScoringValueSets {
  sets: AttributeSet[];
  seederTiers: SeederTierRule[];
}

/**
 * The pre-T12.1 shape: four named arrays. The api still mirrors them next to `sets`, and a stale
 * cached payload carries only these, so the screen normalises both through {@link valueSetsOf}.
 */
export interface LegacyValueSets {
  subtitles?: AttributeRule[];
  resolutions?: AttributeRule[];
  codecs?: AttributeRule[];
  sources?: AttributeRule[];
  seederTiers?: SeederTierRule[];
}

/** What a stored profile may carry: the `sets` list and/or the four historical arrays. */
export type StoredValueSets = Partial<ScoringValueSets> & LegacyValueSets;

/**
 * Every point value the scorer can add or remove. The keys are data (one per value of the active
 * sets plus the fixed signals), so the API — not a hardcoded map — names them; a value added on
 * the global screen is editable on the series screen without a code change.
 */
export type ScoringWeights = Record<string, number>;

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
  values?: StoredValueSets;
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
  /** The weight key this row edits (`subsPtbr`, `res1440p`, `audioJpn`, …), `null` for fixed signals. */
  key: string | null;
}

export interface ScoringAttributeGroup {
  /**
   * Attribute signal. A string, not a union: the criteria are data (T12.1), so a criterion added
   * on `/scoring` gets a group the API names without a web change.
   */
  key: string;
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

/**
 * One line of the rules preview (T15.2): a release the rules approve, in download order — row 0 is
 * what the automatic download would grab. There is one score per row and no verdict, because the
 * list is already the answer: whatever appears here would be downloaded.
 */
export interface ScoringPreviewRow {
  id: number;
  title: string;
  score: number;
  /** `null` when the indexer's feed carries no count; never printed as `0` (T23.1). */
  seeders: number | null;
  /** The release page (`https://nyaa.si/view/2104695`); `null` when the indexer carries no link. */
  url: string | null;
  /** A season pack/batch that covers the previewed episode. */
  isPack: boolean;
  /** Pack only: the file inside the torrent for the previewed episode; `null` otherwise. */
  file: string | null;
  reasons: string[];
}

/**
 * What the rules would download for one episode (T15.2/T15.3).
 *
 * `rows` carries approved releases only, already in download order, so the screen never ranks a
 * second time and never shows a before/after: the table *is* the decision. `episode: null` means
 * the format has no episodes (a film); `approvedCount: 0` is an answer too — the download would
 * report `no_release` — and the screen renders an empty state instead of an empty table.
 */
export interface ScoringPreviewDTO {
  /** Releases the series has stored. */
  releaseCount: number;
  /** Releases the rules approve; `0` means the automatic download has nothing to take. */
  approvedCount: number;
  /** The episode the ranking was made for, or `null` for a film. */
  episode: number | null;
  rows: ScoringPreviewRow[];
  /** Rows the candidate scored with the release page in hand (T14.1). */
  describedRows: number;
  /** Pages the preview read from the network. */
  descriptionFetches: number;
  /** Pages answered by the cache instead of the network. */
  descriptionCacheHits: number;
  /** Pages that could not be read; those rows scored on the title alone. */
  descriptionFailures: number;
  /** Wall time of the page batch. */
  descriptionElapsedMs: number;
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

/** A preview call: the request options plus the episode to simulate (T14.2). */
export interface PreviewRequestOptions extends RequestOptions {
  /** Episode the automatic download should be simulated on; absent = the next without a file. */
  episode?: number;
}

/**
 * `POST /api/v1/scoring/preview` — re-scores one series' stored rows with `profile` over its
 * effective rules. Persists nothing; the series id is part of the body because the global profile
 * itself has no releases to measure against.
 */
export const previewGlobalScoring = (
  seriesId: number,
  profile: ScoringProfile,
  options: PreviewRequestOptions = {},
): Promise<ScoringPreviewDTO> => {
  const { episode, ...request } = options;
  return send<ScoringPreviewDTO>(
    `${GLOBAL_SCORING_PATH}/preview`,
    {
      method: 'POST',
      body: JSON.stringify({
        seriesId,
        profile,
        ...(episode === undefined ? {} : { episode }),
      }),
    },
    request,
  );
};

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

/**
 * `DELETE /api/v1/series/:id/scoring` — drops the series override so it inherits the global
 * profile again. Answers `204`; load the series again to render the inherited numbers.
 */
export const resetSeriesScoring = (seriesId: number, options: RequestOptions = {}): Promise<void> =>
  send<void>(scoringPath(seriesId), { method: 'DELETE' }, options);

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
 * Which weight key a value of a set edits. The API derives the same key with `attributeWeightKey`
 * (`subs/ptbr → subsPtbr`, `resolution/1080p → res1080p`, `source/BD → sourceBd`,
 * `audio/jpn → audioJpn`); the screen needs it locally for rows the API has not seen yet (a value
 * the user just added). `keyPrefix ?? id` names the criterion, exactly like the api.
 */
export const attributeWeightKey = (set: AttributeSet, valueId: string): string => {
  const id = valueId.trim();
  const capitalized = id === '' ? '' : id.slice(0, 1).toUpperCase() + id.slice(1).toLowerCase();
  return `${set.keyPrefix ?? set.id}${capitalized}`;
};

/** `50` → `seeders50`. */
export const seederWeightKey = (minSeeders: number): string => `seeders${minSeeders}`;

/** The band as the screen says it: `50+` when open-ended, `10–49` when closed. */
export const seederTierLabel = (tier: SeederTierRule): string =>
  tier.maxSeeders === undefined ? `${tier.minSeeders}+` : `${tier.minSeeders}–${tier.maxSeeders}`;

const LISTS = ['required', 'preferred', 'rejected', 'aliases', 'preferredGroups'] as const;

const sameList = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((entry, index) => entry === right[index]);

const LIST_ERROR =
  /^(required|preferred|rejected|aliases|preferredGroups):(expected_array|invalid_entry)$/;

/** The four pre-T12.1 arrays, with the id, PT-BR label and key prefix the api gives their set. */
export const LEGACY_SETS: readonly {
  name: 'subtitles' | 'resolutions' | 'codecs' | 'sources';
  id: string;
  label: string;
  keyPrefix: string;
}[] = [
  { name: 'subtitles', id: 'subs', label: 'Legendas', keyPrefix: 'subs' },
  { name: 'resolutions', id: 'resolution', label: 'Resolução', keyPrefix: 'res' },
  { name: 'codecs', id: 'codec', label: 'Codec', keyPrefix: 'codec' },
  { name: 'sources', id: 'source', label: 'Fonte', keyPrefix: 'source' },
];

/** Deep-enough equality for the ordered value sets (plain JSON by construction). */
const sameValueSet = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

/**
 * The ordered criteria, normalising the pre-T12.1 payload into the four sets with the historical
 * labels and prefixes. A payload that already carries `sets` (any api answer since T12.1) passes
 * through untouched, so a stale cached legacy answer and a fresh one render the same screen.
 */
export const valueSetsOf = (profile: ScoringProfile): ScoringValueSets => {
  const stored = profile.values;
  if (stored === undefined) return { sets: [], seederTiers: [] };
  const seederTiers = stored.seederTiers ?? [];
  if (Array.isArray(stored.sets)) return { sets: stored.sets, seederTiers };
  return {
    sets: LEGACY_SETS.map(({ name, id, label, keyPrefix }) => ({
      id,
      label,
      keyPrefix,
      values: stored[name] ?? [],
    })),
    seederTiers,
  };
};

/** The configured Nyaa categories, empty when a pre-T11.2 fixture omits them. */
export const categoriesOf = (profile: ScoringProfile): string[] => profile.categories ?? [];

/**
 * The PATCH body for the global rules screen: only keys whose value differs from the last saved
 * profile, with `weights` carrying only the changed numbers and the criteria list sent whole when
 * it changed (the api replaces every set the body names). `{}` means "nothing to save".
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
  if (!sameValueSet(savedValues.sets, currentValues.sets)) values.sets = currentValues.sets;
  if (!sameValueSet(savedValues.seederTiers, currentValues.seederTiers)) {
    values.seederTiers = currentValues.seederTiers;
  }
  if (Object.keys(values).length > 0) patch.values = values;

  const weights: Partial<ScoringWeights> = {};
  for (const key of Object.keys(current.weights)) {
    if (saved.weights[key] !== current.weights[key]) weights[key] = current.weights[key];
  }
  if (Object.keys(weights).length > 0) patch.weights = weights;

  return patch;
};

/**
 * The PATCH body for the per-series screen (T11.4): the same diff as {@link profilePatch}, minus
 * `values` and `categories`. Those two belong to the global profile — the series screen shows them
 * but never edits them, so a series can never fork a value set by saving an unrelated weight.
 */
export const seriesProfilePatch = (
  saved: ScoringProfile,
  current: ScoringProfile,
): ScoringProfilePatch => {
  const patch = profilePatch(saved, current);
  delete patch.values;
  delete patch.categories;
  return patch;
};

/** Strip blank lines before sending a list to the API. */
export const cleanList = (values: readonly string[]): string[] =>
  values.map((value) => value.trim()).filter((value) => value !== '');

const cleanRules = (rules: readonly AttributeRule[]): AttributeRule[] =>
  rules.map((rule) => {
    const label = rule.label?.trim();
    const tokens = [...new Set(rule.tokens ?? [])].filter((token) => token.trim() !== '');
    return {
      id: rule.id.trim(),
      ...(label !== undefined && label !== '' ? { label } : {}),
      patterns: cleanList(rule.patterns),
      // An empty list is the fallback value, not "no tokens": sending `[]` would make the api read
      // the value as matcherless, which is exactly the fallback the last row already is.
      ...(tokens.length === 0 ? {} : { tokens }),
      weight: rule.weight,
    };
  });

const cleanValueSets = (values: ScoringValueSets): ScoringValueSets => ({
  sets: values.sets.map((set) => ({
    id: set.id.trim(),
    label: set.label.trim(),
    ...(set.keyPrefix === undefined ? {} : { keyPrefix: set.keyPrefix.trim() }),
    ...(set.source === undefined || set.source === 'title' ? {} : { source: set.source }),
    values: cleanRules(set.values),
  })),
  seederTiers: values.seederTiers.map((tier) => ({
    minSeeders: tier.minSeeders,
    ...(tier.maxSeeders === undefined ? {} : { maxSeeders: tier.maxSeeders }),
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
  if (profile.values !== undefined) cleaned.values = cleanValueSets(valueSetsOf(profile));
  if (profile.categories !== undefined) cleaned.categories = cleanList(profile.categories);
  return cleaned;
};

const WEIGHT_ERROR = /^weights:([A-Za-z0-9]+):(expected_integer|out_of_range)$/;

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

const VALUE_SET_ERROR = /^values:(subtitles|resolutions|codecs|sources|seederTiers):(.+)$/;

/** The label of a criterion: the screen's current set label first, then the historical names. */
const criterionLabel = (id: string, labels: Readonly<Record<string, string>>): string =>
  labels[id] ?? VALUE_SET_LABELS[id] ?? id;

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
  if (second === 'max_below_min') {
    return `O máximo do nível ${first ?? ''} de Seeders precisa ser maior que o mínimo.`;
  }
  if (second === 'max_expected_integer') {
    return `O máximo do nível ${first ?? ''} de Seeders precisa ser um número inteiro.`;
  }
  if (second === 'max_out_of_range') {
    return `O máximo do nível ${first ?? ''} de Seeders está fora do intervalo permitido.`;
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

const SETS_PREFIX = 'values:sets:';

/**
 * PT-BR sentence for one T12.3 criterion code (`values:sets:audio:duplicate_value:jpn`, …).
 *
 * The codes are hierarchical: a bare code names the list, a code with one id names the criterion,
 * and a code with a second id names one of its values. `labels` carries the labels the screen is
 * showing, so a criterion the user just added is named the way it appears on the page.
 */
const criteriaErrorLabel = (
  rest: string,
  labels: Readonly<Record<string, string>>,
): string | null => {
  const [first, second, ...more] = rest.split(':');

  if (first === 'expected_array') return 'Os critérios precisam ser uma lista.';
  if (first === 'empty') return 'A lista de critérios precisa ter pelo menos um critério.';
  if (first === 'too_many') return 'Use no máximo 12 critérios.';
  if (first === 'invalid_set') return 'Há um critério inválido na lista.';
  if (first === undefined) return null;

  const label = criterionLabel(first, labels);

  if (second === undefined) return null;
  if (second === 'invalid_id') {
    return more.length === 0
      ? `O identificador do critério \`${first}\` é inválido.`
      : `O identificador \`${more[0] ?? ''}\` é inválido em ${label}.`;
  }
  if (second === 'duplicate_id') return `Já existe um critério \`${first}\`.`;
  if (second === 'expected_label') return `O critério ${label} precisa de um rótulo.`;
  if (second === 'invalid_prefix') {
    return `O prefixo \`${more[0] ?? ''}\` do critério ${label} é inválido.`;
  }
  if (second === 'duplicate_prefix') {
    return `O prefixo \`${more[0] ?? ''}\` já está em uso por outro critério.`;
  }
  if (second === 'invalid_source') {
    return `A fonte \`${more[0] ?? ''}\` do critério ${label} é inválida: use título ou descrição.`;
  }
  if (second === 'empty') return `O critério ${label} precisa de pelo menos um valor.`;
  if (second === 'expected_array') return `Os valores de ${label} precisam ser uma lista.`;
  if (second === 'invalid_value') return `Há um valor inválido em ${label}.`;
  if (second === 'fallback_must_be_last') {
    return `O valor de reserva de ${label} só pode ser o último da lista.`;
  }
  if (second === 'missing_fallback') {
    return `O critério ${label} precisa do valor reservado \`unknown\` no fim.`;
  }
  if (second === 'duplicate_value') {
    return `O critério ${label} já tem o valor ${more[0] ?? ''}.`;
  }
  if (more[0] === 'invalid_pattern') {
    return `O padrão \`${more.slice(1).join(':')}\` de ${second} em ${label} é inválido.`;
  }
  if (more[0] === 'expected_integer') {
    return `O peso de ${second} em ${label} precisa ser um número inteiro.`;
  }
  if (more[0] === 'out_of_range') {
    return `O peso de ${second} em ${label} precisa ficar entre -100 e 100.`;
  }
  if (more[0] === 'invalid_tokens') {
    return `As marcas de ${second} em ${label} precisam ser uma lista.`;
  }
  if (more[0] === 'unknown_token') {
    return `A marca \`${more[1] ?? ''}\` de ${second} em ${label} não existe.`;
  }
  if (more[0] === 'duplicate_token') {
    return `A marca \`${more[1] ?? ''}\` está repetida em ${second} (${label}).`;
  }
  if (more[0] === 'unexpected_patterns') {
    return `Um critério de descrição não usa padrões: em ${second} (${label}) escolha marcas.`;
  }
  if (more[0] === 'unexpected_tokens') {
    return `Um critério de título não usa marcas: em ${second} (${label}) escreva um padrão.`;
  }
  if (more[0] === 'expected_tokens') {
    return `Só o último valor de ${label} pode ficar sem marca; ${second} precisa de pelo menos uma.`;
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
  if (error.startsWith(SETS_PREFIX)) {
    const translated = criteriaErrorLabel(error.slice(SETS_PREFIX.length), labels);
    if (translated !== null) return translated;
  }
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
