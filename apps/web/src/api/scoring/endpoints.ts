import { withQuery } from '../client';
import type { RequestOptions } from '../client';
import { send } from './request';
import type { ScoringDTO, ScoringPreviewDTO, ScoringProfile, ScoringProfilePatch } from './types';

/** The four routes of each scope, as the two rules screens call them. */

const scoringPath = (seriesId: number): string =>
  `/api/v1/series/${encodeURIComponent(String(seriesId))}/scoring`;

const GLOBAL_SCORING_PATH = '/api/v1/scoring';

/** A preview call: the request options plus the episode to simulate (T14.2). */
export interface PreviewRequestOptions extends RequestOptions {
  /** Episode the automatic download should be simulated on; absent = the next without a file. */
  episode?: number;
}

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
