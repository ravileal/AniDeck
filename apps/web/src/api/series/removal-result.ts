import type { RemoveSeriesResultDTO } from '../types/removal.js';

/**
 * The defensive read of `DELETE /api/v1/series/:id` (T49, extended by T96).
 *
 * The body is parsed field by field instead of trusted: an api deployed before T49 answers the old
 * `204` with no body at all, and one before T96 answers only `deletedFiles`. A missing count has to
 * read as "nothing happened on that side", never as a crash — the removal already happened, and the
 * screen only prints these numbers.
 */

/** A non-negative finite number, or `0` for anything the body did not answer. */
const countOf = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;

/** The strings of a list the body may have answered, ignoring anything that is not one. */
const stringsOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];

/** The `{infoHash, error}` pairs a body may carry, with both fields required to keep one. */
const failuresOf = (value: unknown): { infoHash: string; error: string }[] => {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { infoHash, error } = entry as { infoHash?: unknown; error?: unknown };
    if (typeof infoHash !== 'string' || typeof error !== 'string') return [];
    return [{ infoHash, error }];
  });
};

/** The removal's answer, every field defaulted, from an unknown body. */
export const readRemoveSeriesResult = (body: unknown): RemoveSeriesResultDTO => {
  if (typeof body !== 'object' || body === null) {
    return { deletedFiles: 0, deletedPayloads: 0, torrentsRemoved: [], torrentsFailed: [] };
  }
  const record = body as Record<string, unknown>;
  return {
    deletedFiles: countOf(record['deletedFiles']),
    deletedPayloads: countOf(record['deletedPayloads']),
    torrentsRemoved: stringsOf(record['torrentsRemoved']),
    torrentsFailed: failuresOf(record['torrentsFailed']),
  };
};
