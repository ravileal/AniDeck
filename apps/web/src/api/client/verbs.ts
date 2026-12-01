import { ApiError } from './core';
import type { RequestOptions } from './core';
import { request } from './http';

/**
 * The three shapes every typed method is written with: a GET, a write and the payload parser that
 * turns an unreadable body into a stable `ApiError`.
 */

export const get = <T>(path: string, options: RequestOptions): Promise<T> =>
  request<T>(path, options);

export const send = <T>(
  method: 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body: unknown,
  options: RequestOptions,
): Promise<T> =>
  request<T>(path, {
    ...options,
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

/** Path segment guard: numeric ids and queue uuids both survive `encodeURIComponent`. */
export const segment = (value: number | string): string => encodeURIComponent(String(value));

/**
 * Runs a payload parser and turns its rejection into a stable `ApiError`. A well-formed response
 * with an unreadable body is not a network failure; the screens distinguish it by `invalid_payload`
 * and still offer their retry.
 */
export const parsePayload = <T>(parse: (value: unknown) => T, body: unknown): T => {
  try {
    return parse(body);
  } catch (error) {
    throw new ApiError(
      502,
      'invalid_payload',
      error instanceof Error && error.message !== ''
        ? error.message
        : 'Resposta inesperada do servidor',
    );
  }
};
