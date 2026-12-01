/**
 * Scoring rules data access (tasks T9.11, T11.3, T11.4, T12.3) — the public face of `./scoring/`.
 *
 * Two scopes share one contract: the one global profile every series inherits
 * (`/api/v1/scoring`) and the per-series override (`/api/v1/series/:id/scoring`). A series only
 * names the keys it changes: `values` and `categories` live in the global profile, so a series
 * patch is always a diff of lists, the size/language rules and the weights.
 *
 * The module is a barrel on purpose — the screens and the tests import `../api/scoring` and always
 * will; the pieces behind it are:
 *
 * - `scoring/types` — the DTOs and the value-set shapes;
 * - `scoring/request` — `ScoringRequestError` and the call that keeps every validation string;
 * - `scoring/endpoints` — the eight routes of the two scopes;
 * - `scoring/profile` — weight keys, the PATCH diff and the cleaning;
 * - `scoring/errors` — the PT-BR sentence for each validation code.
 */
export * from './scoring/types';
export * from './scoring/request';
export * from './scoring/endpoints';
export * from './scoring/profile';
export * from './scoring/errors';
