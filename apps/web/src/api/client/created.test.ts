import { describe, expect, it } from 'vitest';
import { ApiError } from './core';
import { asCreatedSeries } from './created';
import type { SeriesDTO } from '../types';

/**
 * `POST /api/v1/series` answers the row it created, and that row's `id` is the route the previews
 * open. The guard is the client's, so every caller gets the same answer for an answer it cannot
 * use: a rejection the screen paints instead of `/tv/series/undefined`.
 */

const created = (overrides: Partial<SeriesDTO> = {}): SeriesDTO =>
  ({ id: 42, anilistId: 101573, ...overrides }) as SeriesDTO;

describe('asCreatedSeries', () => {
  it('accepts a row with a positive integer id', () => {
    const answer = created();
    expect(asCreatedSeries(answer)).toBe(answer);
  });

  it('refuses the answers that cannot become a route', () => {
    for (const answer of [
      { anilistId: 101573 },
      { id: null },
      { id: 0 },
      { id: -3 },
      { id: 4.5 },
      { id: '42' },
      [],
    ]) {
      expect(() => asCreatedSeries(answer as unknown as SeriesDTO)).toThrowError(ApiError);
    }
  });

  it('names the failure as a malformed answer, never as a network one', () => {
    try {
      asCreatedSeries({} as SeriesDTO);
      expect.unreachable('the guard must throw');
    } catch (error) {
      expect(error).toMatchObject({ status: 0, code: 'malformed_answer' });
      expect((error as Error).message).toContain('sem identificador');
    }
  });
});
