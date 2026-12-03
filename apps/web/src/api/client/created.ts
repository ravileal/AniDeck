import { ApiError } from './core';
import type { SeriesDTO } from '../types';

/**
 * The series a `POST /api/v1/series` created, checked before any screen routes to it.
 *
 * The answer is a `SeriesDTO`, and its `id` is what the caller navigates to (`/tv/series/:id`,
 * `/series/:id`). An answer that does not carry one — an api behind a proxy, a stub, a shape that
 * changed — used to become the *route*: the previews navigated to `/tv/series/undefined`, a
 * destination the viewer cannot use and cannot leave. The check is here, in the client, so every
 * caller of the write gets the same answer: a rejection the screen already knows how to paint.
 */
export function asCreatedSeries(answer: SeriesDTO): SeriesDTO {
  const id: unknown = answer?.id;
  if (typeof id === 'number' && Number.isInteger(id) && id > 0) return answer;
  throw new ApiError(0, 'malformed_answer', 'a api respondeu uma série sem identificador');
}
