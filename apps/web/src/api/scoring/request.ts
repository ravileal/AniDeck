import { API_BASE } from '../client';
import type { RequestOptions } from '../client';

/**
 * The rules screens' own request path (T9.11).
 *
 * The shared `client.ts` normalises every failure into an `ApiError` but keeps only a message; the
 * rules screens must show *every* validation error the API returned, so this module keeps the
 * `errors` array of a `400` intact and the pages render one line per entry (translated to PT-BR).
 */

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

/**
 * One scoring request. Unlike the generic client this never retries and never collapses the error
 * body: a `400` becomes a `ScoringRequestError` carrying one string per validation failure.
 */
export const send = async <T>(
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
