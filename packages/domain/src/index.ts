/**
 * Domain barrel. Entities, value objects and the queue state machine land in T1.2
 * (phase P1); this skeleton only fixes the package identity and one shared type so the
 * workspace wiring is real rather than an empty file.
 */
export const DOMAIN_PACKAGE = '@ravileal/anime-tracker-domain';

/** AniList media formats the tracker cares about (F7). */
export type MediaFormat = 'TV' | 'MOVIE' | 'OVA' | 'ONA' | 'SPECIAL' | 'MUSIC';
