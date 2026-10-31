import type { AniListPort } from './series.providers.js';

/**
 * Season identity of a tracked item (task T9.15).
 *
 * AniList already keys one media entry per cour, so "which season is this?" has a precise answer:
 * count the `PREQUEL` seasons. An entry with no prequel season is season 1, its direct sequel is
 * season 2, and so on (`index = hops + 1`). The result is stored once at add time in
 * `series.season_index`; it is an identity fact, not a query-time filter.
 *
 * "Prequel season" is narrower than AniList's `PREQUEL` relation type: the database also files OVAs,
 * specials and recap movies as the prequel of a TV entry (Shingeki no Kyojin's OVA is the `PREQUEL`
 * of season 1). Only serial entries (TV/TV_SHORT/ONA) form a cour chain, so a movie is a movie and an
 * OVA does not turn season 1 into season 2.
 *
 * The walk is best-effort by design: a metadata outage must never block adding a series. Any
 * failure (a throw or a `null` answer) ends the walk and keeps the hops counted so far, so the
 * answer is always at least `1`. The hop limit also makes a malformed relation cycle terminate.
 */

/** How many prequel hops a walk follows before it stops (the season can be at most `maxHops + 1`). */
export const DEFAULT_MAX_HOPS = 10;

/** Formats that are a cour of a series; an OVA/special/movie is not a season. */
const SEASON_FORMATS: ReadonlySet<string> = new Set(['TV', 'TV_SHORT', 'ONA']);

const isSeasonEntry = (format: string | null): boolean =>
  format !== null && SEASON_FORMATS.has(format);

const isPrequelSeason = (relation: { relationType: string; format: string | null }): boolean =>
  relation.relationType === 'PREQUEL' && isSeasonEntry(relation.format);

/** `maxHops` is a bound, so a negative/fractional value is clamped to "walk nothing". */
const hopLimit = (maxHops: number): number =>
  Number.isInteger(maxHops) && maxHops > 0 ? maxHops : 0;

/**
 * Season index of `anilistId`, derived from AniList's `PREQUEL` chain. Never throws.
 *
 * The second and later hops ask AniList for the predecessor entry; the first hop re-uses the same
 * `getById` the caller already needed for the series fields, which the real client serves from its
 * 30-minute cache.
 */
export async function resolveSeasonIndex(
  aniList: AniListPort,
  anilistId: number,
  maxHops: number = DEFAULT_MAX_HOPS,
): Promise<number> {
  const limit = hopLimit(maxHops);
  let hops = 0;
  let current = anilistId;

  while (hops < limit) {
    let media;
    try {
      media = await aniList.getById(current);
    } catch {
      // AniList failed mid-walk: the count so far is the best answer we have.
      break;
    }
    if (media === null) break;
    // A movie/OVA is not a cour: it is season 1 of its own identity.
    if (!isSeasonEntry(media.format)) break;

    // AniList may return several edges of the same type; the first season is the chain link.
    const prequel = media.relations.find(isPrequelSeason);
    if (prequel === undefined) break;

    hops += 1;
    current = prequel.anilistId;
  }

  return Math.max(1, hops + 1);
}
