import { normalizeTitle } from '@ravileal/anime-tracker-indexers';

/**
 * Identity of a series the tracker adopted from disk without AniList answering for it.
 *
 * `series.anilist_id` is `NOT NULL UNIQUE` (the tracker's stable key), so a row created from a
 * folder name alone still needs a number. It gets a **negative, deterministic** one: every id
 * AniList can answer is positive, so the sign is the marker — an adopted row whose metadata is
 * still pending carries `anilistId < 0` and no code may send it to AniList.
 *
 * Deterministic because two runs adopting the same folder must land on the same identity: the
 * unique index is then the second guard behind the title dedupe, not a source of surprises. The
 * hash is FNV-1a over the normalised title, so `Bleach` and ` Bleach ` are one identity.
 *
 * This module is deliberately tiny and framework-free: the importer (which creates the row) and
 * the metadata refresh (which must refuse to spend a call on it) both read the same rule.
 */

/** FNV-1a 32-bit: enough to keep library folder names apart, small enough to stay a safe integer. */
const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/**
 * Ceiling of the synthetic magnitude. `2_000_000_000` keeps the negative id inside SQLite's signed
 * 64-bit integer and the api's `number`, and stays below every AniList id by sign alone.
 */
export const PENDING_ID_CEILING = 2_000_000_000;

/** The synthetic identity of `title`: always negative, stable across runs. */
export function pendingAnilistId(title: string): number {
  const key = normalizeTitle(title);
  let hash = FNV_OFFSET_BASIS;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return -((hash % PENDING_ID_CEILING) + 1);
}

/**
 * `true` for a row whose metadata is pending: it was adopted from a folder name and AniList never
 * answered for it. Such a row is never looked up by id — `getById` would spend a request on a
 * number that cannot exist — and it is never a candidate for the metadata refresh.
 */
export const isPendingAnilistId = (anilistId: number): boolean =>
  !Number.isInteger(anilistId) || anilistId < 0;
