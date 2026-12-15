/**
 * Release markers that are not the episode number itself: the season the title names, its re-upload
 * version (`v2`) and the two markers that say "this row carries a whole run" (`batch`/`complete`
 * and the title words that name something shorter than a season, T9.8).
 */

import { captureNumber } from './episodes.js';

/**
 * Words that name something **shorter than a season**, so a title carrying one stays unnumbered
 * and non-pack even when it names no episode (T9.8):
 *
 * - a film: `Movie`, `Filme`/`Filmes`, `Le Film`, `Película`, the `劇場版`/`Gekijouban` prefix;
 * - an OVA/OAD/ONA, a special (`Special`, `Especial`, `特別編`, `番外編`, `SP`), a recap
 *   (`Recap`, `総集編`) — a handful of files at most, never a cour;
 * - a creditless opening/ending or a promo (`NCOP`, `NCED`, `Creditless`, `PV`, `Trailer`,
 *   `Teaser`) — minutes of video.
 *
 * `SP` is the dangerous one: as a plain substring it would fire on `Spy x Family`, `Spoilers`,
 * `[SubsPlease]` and any code glued to it (`SP1`). The lookarounds demand a non-letter, non-digit
 * on both sides, so `SP` only counts as its own token — and they are Unicode-aware on purpose,
 * because a JS `\b` is ASCII-only and would mis-read a marker next to `é` or `総`.
 * `-hen`/`編` (an arc suffix, not a format) and a `Picture Drama`/`Omake` bonus are out of scope.
 */
export const NON_SEASON_MARKER_RE = new RegExp(
  [
    // A film.
    '(?<![\\p{L}])(?:movies?|filmes?|films?|pel[ií]culas?|gekijouban|劇場版)(?![\\p{L}])',
    // A short-form release: OVA/OAD/ONA, a special, a recap.
    '(?<![\\p{L}])(?:ovas?|oads?|onas?|specials?|especiais?|especial|recaps?|総集編|特別編|番外編)(?![\\p{L}])',
    // `SP`/`SPs` only as its own token — see the `Spy`/`Spoilers` cases above.
    '(?<![\\p{L}\\p{N}])sps?(?![\\p{L}\\p{N}])',
    // A creditless OP/ED or a promo clip.
    '(?<![\\p{L}\\p{N}])(?:ncop|nced|creditless|pvs?|trailers?|teasers?)(?![\\p{L}\\p{N}])',
  ].join('|'),
  'iu',
);

/** `batch`, `complete`, `全集`, `全12集`: the title says it carries a run. */
const BATCH_MARKER_RE = /\b(?:batch|complete|全集|全\d+集)\b/i;

/** `Part 1`/`Cour 2`: a numbered cour segment, shorter than the season it belongs to (SC-D2). */
const PART_SEGMENT_RE = /\b(?:part|cour)\s*\d{1,4}\b/i;

/** A digit-less `Final Season`: a specific last cour, not a numbered season a pack can claim. */
const FINAL_SEASON_RE = /\bfinal\s+season\b/i;

/** A release year (`2001`, `(2026)`, `[2001]`): film titles carry one, bare packs usually do not. */
const RELEASE_YEAR_RE = /\b(?:19|20)\d{2}\b/;

export function detectSeason(title: string): number | null {
  const seasonEpisode = /\bS(\d{1,2})\s*E(?:P)?\s*\d{1,4}/i.exec(title);
  if (seasonEpisode !== null) return captureNumber(seasonEpisode, 1);
  // `S01` and the versioned `S01v2` (a re-upload of the whole cour) both name a season.
  const short = /\bS(\d{1,2})(?:v\d{1,2})?(?![\dA-Za-z])/i.exec(title);
  if (short !== null) return captureNumber(short, 1);
  const word = /\bseason\s*(\d{1,2})\b/i.exec(title);
  if (word !== null) return captureNumber(word, 1);
  const ordinal = /\b(\d{1,2})(?:st|nd|rd|th)\s+season\b/i.exec(title);
  if (ordinal !== null) return captureNumber(ordinal, 1);
  return null;
}

export function detectVersion(title: string): number {
  const attached = /(?<=\d)v(\d{1,2})(?![\w])/i.exec(title);
  if (attached !== null) return captureNumber(attached, 1) || 1;
  const prefixed = /(?<![A-Za-z0-9])v(\d{1,2})(?![\w])/i.exec(title);
  if (prefixed !== null) return captureNumber(prefixed, 1) || 1;
  const word = /\b(?:ver(?:sion)?\.?\s*)(\d{1,2})(?![\w])/i.exec(title);
  if (word !== null) return captureNumber(word, 1) || 1;
  return 1;
}

export function hasBatchMarker(title: string): boolean {
  return BATCH_MARKER_RE.test(title);
}

/** `batch`/`complete` in the title, or several numbered episodes: a run, not one file. */
export function isBatchRelease(title: string, episodes: readonly number[]): boolean {
  return hasBatchMarker(title) || episodes.length > 1;
}

/**
 * Three ways a release carries a whole season (T9.8):
 *
 * 1. it names several episodes starting at 1 (`01-13`),
 * 2. it names a season and no episode (`Show S01 [1080p]`),
 * 3. it names neither (`[BD_SUBS] [BD][1080p][PT-BR] Yagate Kimi ni Naru`).
 *
 * Cases 2 and 3 are one test — "no episode number, and nothing that names a film/special/segment" —
 * because the absence of an episode is the signal and a season marker only confirms it. The marker
 * guard is what keeps a film or a `Part 1` cour segment from claiming every episode of a cour.
 */
/**
 * Something shorter than a whole season, named in the title: an unnumbered `Part 1` segment or a
 * digit-less `Final Season` carries one cour (SC-D2), and a year-bearing title with no season or
 * batch claim is a film release, not a pack (SC-D5 measured Spirited Away titles). Absence of an
 * episode number must not promote any of them to a pack. A numbered final season (`Final Season 4`)
 * still names the season it carries, and a bare year-less unnumbered title stays a pack (T9.8).
 */
function namesShorterThanSeason(title: string): boolean {
  if (PART_SEGMENT_RE.test(title)) return true;
  if (FINAL_SEASON_RE.test(title) && detectSeason(title) === null) return true;
  return RELEASE_YEAR_RE.test(title) && detectSeason(title) === null && !hasBatchMarker(title);
}

export function isSeasonPack(episodes: readonly number[], title: string): boolean {
  if (episodes.length > 1 && episodes[0] === 1) return true;
  return (
    episodes.length === 0 && !NON_SEASON_MARKER_RE.test(title) && !namesShorterThanSeason(title)
  );
}
