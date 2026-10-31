import { API_BASE, withQuery } from './client';
import type { RequestOptions } from './client';

/**
 * Per-series scoring rules data access (task T9.11).
 *
 * The shared `client.ts` normalises every failure into an `ApiError` but keeps only a message; the
 * rules screen must show *every* validation error the API returned, so this module keeps the
 * `errors` array of a `400` intact and the page renders one line per entry (translated to PT-BR).
 */

export interface ScoringWeights {
  subsPtbr: number;
  subsMulti: number;
  subsUnknown: number;
  subsRaw: number;
  subsEng: number;
  res2160p: number;
  res1080p: number;
  res720p: number;
  res480p: number;
  codecAv1: number;
  codecH265: number;
  codecH264: number;
  sourceBd: number;
  sourceWeb: number;
  sourceTv: number;
  sourceDvd: number;
  seeders50: number;
  seeders10: number;
  seeders1: number;
  trusted: number;
  categoryEnglish: number;
  categoryNonEnglish: number;
  preferredGroup: number;
  preferredTerm: number;
  sizeWithinLimit: number;
  sizeOverLimit: number;
  titleMatch: number;
  episodeMatch: number;
  episodePack: number;
  seasonMatch: number;
  seasonMismatch: number;
}

export type WeightKey = keyof ScoringWeights;

export interface ScoringProfile {
  required: string[];
  preferred: string[];
  rejected: string[];
  aliases: string[];
  preferPtbr: boolean;
  preferredGroups: string[];
  maxSizeGb?: number;
  weights: ScoringWeights;
}

export type ScoringProfilePatch = Partial<Omit<ScoringProfile, 'weights'>> & {
  weights?: Partial<ScoringWeights>;
};

export interface ScoringAttributeValue {
  value: string;
  label: string;
  count: number;
  weight: number;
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
  key: ScoringAttributeKey;
  label: string;
  values: ScoringAttributeValue[];
}

export interface ScoringDTO {
  seriesId: number;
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
 * Which weight controls each attribute value. The API names the group and the value, not the key,
 * because that is what a user sees; this table is the one place the screen maps them back.
 */
const WEIGHT_KEYS: Readonly<Record<ScoringAttributeKey, Readonly<Record<string, WeightKey>>>> = {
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

/** Weight key behind an attribute value, or `null` when the value is worth a fixed 0. */
export const weightKeyFor = (group: ScoringAttributeKey, value: string): WeightKey | null => {
  if (group === 'group') return 'preferredGroup';
  return WEIGHT_KEYS[group][value] ?? null;
};

const LISTS = ['required', 'preferred', 'rejected', 'aliases', 'preferredGroups'] as const;

const sameList = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((entry, index) => entry === right[index]);

/**
 * The PATCH body for the screen: only keys whose value differs from the last saved profile, with a
 * `weights` object that itself carries only the changed weights. `{}` means "nothing to save".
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

  const weights: Partial<ScoringWeights> = {};
  for (const key of Object.keys(current.weights) as WeightKey[]) {
    if (saved.weights[key] !== current.weights[key]) weights[key] = current.weights[key];
  }
  if (Object.keys(weights).length > 0) patch.weights = weights;

  return patch;
};

/** Strip blank lines before sending a list to the API. */
export const cleanList = (values: readonly string[]): string[] =>
  values.map((value) => value.trim()).filter((value) => value !== '');

/** A form profile with every list trimmed and de-blanked, ready for PATCH/preview. */
export const cleanProfile = (profile: ScoringProfile): ScoringProfile => ({
  ...profile,
  required: cleanList(profile.required),
  preferred: cleanList(profile.preferred),
  rejected: cleanList(profile.rejected),
  aliases: cleanList(profile.aliases),
  preferredGroups: cleanList(profile.preferredGroups),
  weights: { ...profile.weights },
});

const WEIGHT_ERROR = /^weights:([A-Za-z0-9]+):(expected_integer|out_of_range)$/;
const LIST_ERROR =
  /^(required|preferred|rejected|aliases|preferredGroups):(expected_array|invalid_entry)$/;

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
