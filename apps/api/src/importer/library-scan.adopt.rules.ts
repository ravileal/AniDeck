import { normalizeTitle } from '@ravileal/anime-tracker-indexers';
import type { AnimeMetadata } from '../metadata/index.js';

/**
 * The pure rules of library adoption (T36, `adopt: true`): what a folder is called and which
 * AniList entry — if any — answers that name.
 *
 * Kept apart from `library-scan.rules.ts` because they answer a different question: that module
 * decides whether a *file* may become an episode, this one decides whether a *folder* may become a
 * series. Neither loosens the other.
 */

/**
 * One series a scan created (or, on a dry run, would create) out of a folder name.
 *
 * `metadataPending` is the honesty flag: the row exists and its files are playable, but AniList
 * never answered for it, so title/artwork/year may still be missing. On a dry run `seriesId` is
 * `null` — nothing was written.
 */
export interface LibraryScanAdoption {
  readonly path: string;
  readonly seriesId: number | null;
  readonly title: string;
  readonly metadataPending: boolean;
}

/** `_`, `|` and `·` separate words in a folder name the way a space does. */
const FOLDER_SEPARATOR_RE = /[_|·]+/g;
/** A dash standing between two words is a separator; the one inside `2-banme` is part of the name. */
const STANDALONE_DASH_RE = /(?<=[\p{L}\p{Nd}])[ \t]*[-–—][ \t]+(?=[\p{L}\p{Nd}])/gu;
/** `[BD]`, `(2004)`, `【…】` — a release note on the folder, never the series name. */
const FOLDER_TAG_RE = /\[[^\]]*\]|\([^)]*\)|【[^】]*】/g;
/** Everything a title does not need; keeps the punctuation titles really use (`:`, `-`, `'`, `&`). */
const FOLDER_NOISE_RE = /[^\p{L}\p{Nd} :'’?!&,.-]+/gu;

/**
 * The title a folder names, for a series that has to be created without AniList: the folder name
 * with its separators, release tags and stray punctuation cleaned up, and nothing invented.
 *
 * `Cyberpunk- Edgerunners 2` → `Cyberpunk Edgerunners 2`, `Yagate_Kimi_ni_Naru` → `Yagate Kimi ni
 * Naru`, `Tokyo Revengers (2018)` → `Tokyo Revengers`. The dash rule is narrow on purpose: a dash
 * glued to both words (`2-banme`) belongs to the title, one that already had a space after it was
 * the folder author's separator.
 */
export function seriesTitleFromFolder(folder: string): string {
  return folder
    .replace(FOLDER_TAG_RE, ' ')
    .replace(FOLDER_SEPARATOR_RE, ' ')
    .replace(STANDALONE_DASH_RE, ' ')
    .replace(FOLDER_NOISE_RE, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.,:-]+|[\s.,:-]+$/g, '')
    .trim();
}

/** Formats that are a cour of a series; when a folder matches two entries, the serial one wins. */
const SERIAL_FORMATS: ReadonlySet<string> = new Set(['TV', 'TV_SHORT', 'ONA']);

/** Every name AniList answered for one entry, in the order the folder matcher prefers. */
const mediaAliases = (media: AnimeMetadata): string[] =>
  [media.titleRomaji, media.titleEnglish ?? '', ...media.synonyms].filter((alias) => alias !== '');

/**
 * The AniList entry whose own title **is** the folder name, or `null`.
 *
 * Equality after `normalizeTitle`, nothing looser: adoption writes a permanent row, and a fuzzy
 * match would attach a library to the wrong show with no one to notice. Among exact matches the
 * serial entry (TV/TV_SHORT/ONA) wins over a movie/special carrying the same name, then AniList's
 * own order (relevance, then popularity) decides.
 *
 * `null` is a normal answer, not a failure: the folder then becomes a series titled after itself
 * with its metadata pending.
 */
export function pickMetadataCandidate(
  folderTitle: string,
  results: readonly AnimeMetadata[],
): AnimeMetadata | null {
  const key = normalizeTitle(folderTitle);
  if (key === '') return null;

  const exact = results.filter((media) =>
    mediaAliases(media).some((alias) => normalizeTitle(alias) === key),
  );
  const serial = exact.find((media) => media.format !== null && SERIAL_FORMATS.has(media.format));
  return serial ?? exact[0] ?? null;
}
