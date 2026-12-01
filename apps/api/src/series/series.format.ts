/**
 * AniList `Media.format` semantics the api needs beyond the season chain (task T14.2).
 *
 * The rule itself lives in the domain package, under its own subpath entry
 * (`@ravileal/anime-tracker-domain/episodic-formats`), because the web asks the same question to
 * build the same rules preview: one implementation shared through the workspace, instead of a copy
 * on each side of the wire. This module keeps the api's import path (`../series/series.format.js`)
 * while the api is not the owner of the answer.
 *
 * Why the subpath and not the domain barrel: the barrel's runtime surface is pinned by
 * `packages/domain/src/index.spec.ts`, which asserts the exact exported vocabulary. The formats are
 * a second, narrower entry point — additive on purpose, so the barrel contract does not move.
 */
export {
  EPISODIC_FORMATS,
  isEpisodicFormat,
} from '@ravileal/anime-tracker-domain/episodic-formats';
