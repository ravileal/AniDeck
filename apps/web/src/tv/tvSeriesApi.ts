/**
 * The TV series screen's view of the api contract (T37 F5, T71) — the public face of `../api/tv/`.
 *
 * Two reasons this layer exists instead of calling `api.getSeries` directly:
 *
 * 1. **The fields are newer than the frozen web DTO.** `episode.progress`, `episode.thumbUrl` and
 *    `series.bannerImage` arrived with F5; `../api/types` is the desktop's mirror of a contract that
 *    predates them. Widening it there would make every desktop screen read fields it does not use,
 *    so the TV layer declares the three additions for itself and treats a missing one as `null`.
 * 2. **`POST …/watch` answers a status the generic client throws away.** `200` and `202` mean
 *    different things here ("already playable" vs "a download was just queued"), and that is what
 *    decides whether the screen opens the player or starts polling.
 *
 * The pieces live in `../api/tv`: `types` (the TV's DTOs), `normalize` (the defensive reads) and
 * `calls` (the routes). Every screen keeps importing this module, unchanged.
 */
export * from '../api/tv/types';
export * from '../api/tv/normalize';
export * from '../api/tv/calls';
