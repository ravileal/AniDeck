/**
 * The library scan's decision rules (task T36): which files are candidates, which series a folder
 * names and which episode a filename carries.
 *
 * Everything here is pure — filesystem walking lives in `library-scan.files.ts`, the write loop in
 * `library-scan.service.ts` — so the naming and matching rules can be proved without a disk.
 *
 * Two rules keep the scan honest: **never guess** (a folder that names two series, or none, is
 * reported as ambiguous) and **never overwrite a choice** (an existing row is the user's choice or
 * an earlier import, and the scan leaves it untouched).
 */

import { normalizeTitle, parseRelease, titleMatchScore } from '@ravileal/anime-tracker-indexers';
import path from 'node:path';
import type { Series } from '../db/types.js';
import type { LibraryScanAdoption } from './library-scan.adopt.rules.js';
import { VIDEO_EXTENSIONS } from './map.samples.js';

/**
 * Extensions the scan accepts: `map.ts`'s set plus `.ts` (MPEG transport stream), which the task
 * names explicitly and which the playback route already treats as a video.
 */
export const LIBRARY_VIDEO_EXTENSIONS: ReadonlySet<string> = new Set([...VIDEO_EXTENSIONS, '.ts']);

/**
 * Files at least this large are episodes. The task's threshold, absolute on purpose: a library has
 * no torrent manifest to compare against, so the size floor is the only signal that separates an
 * episode from a preview or a teaser. Named samples are dropped regardless of size.
 */
export const LIBRARY_MIN_FILE_BYTES = 20 * 1024 * 1024;

/** `Season 4`, `season4`, `Temporada 4` — the season-folder shapes the task and the library use. */
const SEASON_FOLDER_RE = /^(?:season|temporada)\s*(\d{1,2})$/i;
/** `S04` as a folder name. */
const SEASON_FOLDER_SHORT_RE = /^s(\d{1,2})$/i;

const SAMPLE_NAME_RE = /(?:^|[^a-z0-9])sample(?:[^a-z0-9]|$)/i;

/**
 * Score a short library folder earns when its tokens open a series title. Between the scorer's
 * `0.75` (tokens in order) and `0.9` (the alias opens the title): a folder is a name someone typed,
 * not a release name, so it ranks below a release carrying the whole title and above a coincidental
 * token sequence.
 */
export const SHORT_FORM_SCORE = 0.85;

/** Why one path produced no row. Every entry is a path the operator may fix by hand. */
export type LibraryScanReason =
  /** The folder names two or more series with the same score; the scan refuses to pick one. */
  | 'title_ambiguous'
  /** No series title matched the folder at all. */
  | 'title_unknown'
  /** A video file directly under `LIBRARY_PATH`, so no first-level folder names its series. */
  | 'no_series_folder'
  /** The name carries no episode number (a movie, a special, an extra). */
  | 'no_episode'
  /** The episode row could not be materialised (a database refusal, not a naming problem). */
  | 'episode_unavailable';

export interface LibraryScanAmbiguity {
  readonly path: string;
  readonly reason: LibraryScanReason;
}

export interface LibraryScanRequest {
  /** Report what would be written without writing anything. */
  readonly dryRun?: boolean;
  /** Root override; defaults to `LIBRARY_PATH`. */
  readonly path?: string;
  /**
   * Adopt the folders no series answers for: create the series from the folder name and register
   * its files. Off by default, so a plain scan keeps refusing `title_unknown`.
   */
  readonly adopt?: boolean;
}

/**
 * One series this run created (or, on a dry run, would create) out of a folder name — the shape
 * lives with the adoption rules; re-exported here so the scan's answer is one type.
 */
export type { LibraryScanAdoption } from './library-scan.adopt.rules.js';

export interface LibraryScanResult {
  /** Video files considered, after the `.part`/sample/size filters. */
  readonly scanned: number;
  /** Rows written — or, on `dryRun`, rows that would be written. */
  readonly registered: number;
  /** Files whose episode already has a row (this path or another one): never overwritten. */
  readonly skipped: number;
  /** Files (and folders) the scan refused to decide on. */
  readonly ambiguous: LibraryScanAmbiguity[];
  /** Series adopted from a folder name on this run, empty unless `adopt` was asked for. */
  readonly adopted: LibraryScanAdoption[];
  readonly dryRun: boolean;
}

/** A scan that cannot even start: the root is missing or unreadable. */
export class LibraryScanError extends Error {
  constructor(readonly code: 'library_path_missing') {
    super(code);
    this.name = 'LibraryScanError';
  }
}

export const isVideoFile = (filePath: string): boolean =>
  LIBRARY_VIDEO_EXTENSIONS.has(path.extname(filePath).toLowerCase());

/** `.part`, samples and system directories (`@eaDir`, `.Trash`) are never episodes. */
export const isIgnoredDirectory = (name: string): boolean =>
  name.startsWith('.') || name.startsWith('@');

export const isIgnoredFile = (filePath: string): boolean => {
  const base = path.basename(filePath).toLowerCase();
  return base.includes('.part') || SAMPLE_NAME_RE.test(base);
};

/**
 * Every alias a folder may match, in the order the release scorer prefers: romaji, english, then
 * the AniList synonyms. Native titles are left out on purpose — a library folder is named in Latin
 * script, so `東京リベンジャーズ` as an alias could only add false positives.
 */
const aliasesOf = (series: Series): string[] => {
  const values = [series.titleRomaji, series.titleEnglish ?? '', ...series.synonyms];
  const aliases: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const trimmed = value.trim();
    const key = trimmed.toLowerCase();
    if (trimmed === '' || seen.has(key)) continue;
    seen.add(key);
    aliases.push(trimmed);
  }
  return aliases;
};

const tokensOf = (normalized: string): string[] =>
  normalized.split(' ').filter((token) => token !== '');

/** `true` when `alias` tokens open with all of `folder` tokens (`Tokyo Revengers` → `… Santen …`). */
const isTokenPrefix = (folderTokens: readonly string[], aliasTokens: readonly string[]): boolean =>
  folderTokens.length >= 2 &&
  aliasTokens.length > folderTokens.length &&
  folderTokens.every((token, index) => aliasTokens[index] === token);

/**
 * Best score one series earns for a folder name: exact (1), the scorer's table (0.6–0.9), or the
 * short-form rule (`SHORT_FORM_SCORE`). Zero when nothing matches.
 */
const scoreFolder = (folder: string, folderTokens: readonly string[], series: Series): number => {
  const normalizedFolder = folderTokens.join(' ');
  let best = 0;

  for (const alias of aliasesOf(series)) {
    const normalizedAlias = normalizeTitle(alias);
    if (normalizedAlias === '') continue;
    if (normalizedAlias === normalizedFolder) return 1;
    if (isTokenPrefix(folderTokens, tokensOf(normalizedAlias))) {
      best = Math.max(best, SHORT_FORM_SCORE);
    }
    // The release scorer's table, run in the direction it was written for: the folder is the
    // "release title" and the series title is the alias.
    best = Math.max(best, titleMatchScore(folder, [alias]).score);
  }

  return best;
};

export interface SeriesFolderMatch {
  readonly series: Series | null;
  readonly reason?: LibraryScanReason;
}

/**
 * Resolve one first-level folder to a series: exact first, then the scorer's table, then the
 * short-form rule. A tie at the top score is refused instead of picking the first row — an episode
 * registered against the wrong series is worse than one left unregistered. Exported so the rule can
 * be read (and tested) without the filesystem.
 */
export function matchSeriesFolder(folder: string, series: readonly Series[]): SeriesFolderMatch {
  const folderTokens = tokensOf(normalizeTitle(folder));
  if (folderTokens.length === 0) return { series: null, reason: 'title_unknown' };

  let bestScore = 0;
  let best: Series[] = [];
  for (const candidate of series) {
    const score = scoreFolder(folder, folderTokens, candidate);
    if (score === 0 || score < bestScore) continue;
    if (score > bestScore) {
      bestScore = score;
      best = [candidate];
      continue;
    }
    best.push(candidate);
  }

  if (bestScore === 0) return { series: null, reason: 'title_unknown' };
  if (best.length > 1) return { series: null, reason: 'title_ambiguous' };
  return { series: best[0] ?? null };
}

/** `Season 4` / `S04` / `Temporada 4` in the path below the series folder, else `null`. */
const seasonFromFolders = (directory: string, seriesFolder: string): number | null => {
  const relative = path.relative(seriesFolder, directory);
  const segments = relative === '' ? [] : relative.split(path.sep);
  for (const segment of segments) {
    const long = SEASON_FOLDER_RE.exec(segment.trim());
    if (long !== null) return Number(long[1]);
    const short = SEASON_FOLDER_SHORT_RE.exec(segment.trim());
    if (short !== null) return Number(short[1]);
  }
  return null;
};

/**
 * Season for one file.
 *
 * Order: the folder structure (`Season 4/`, `S04/`, `Temporada 4/`), then `Sxx` in the name, then
 * the series' own season of the franchise (`series.seasonIndex`) — not a hard-coded `1`. A library
 * folder is flat far more often than not, and Tokyo Revengers' fourth season sits in
 * `Tokyo Revengers/` with files named ` - 02 `: defaulting to `1` would file that episode under a
 * season the series does not have, while `1` stays the answer for a show that is its first season.
 */
export const seasonOfFile = (filePath: string, seriesFolder: string, seriesSeason = 1): number => {
  const fromFolder = seasonFromFolders(path.dirname(filePath), seriesFolder);
  if (fromFolder !== null) return fromFolder;
  const parsed = parseRelease(path.basename(filePath));
  if (typeof parsed.season === 'number' && parsed.season > 0) return parsed.season;
  return seriesSeason > 0 ? seriesSeason : 1;
};

/**
 * `S01E05`, `Episode 5`, `E05`, `05v2` — a marker that names an episode by itself, so it can be
 * trusted wherever it sits in the name (a series title rarely carries one).
 */
const STRUCTURED_EPISODE_RE =
  /\bS\d{1,2}\s*E(?:P)?\s*\d{1,4}|\b(?:episode|ep)\.?\s*\d{1,4}|\bE(?:P)?\s*\d{1,4}|\b\d{1,4}\s*v\s*\d{1,2}/i;

/**
 * The separators a library file name puts between its parts: the anime ` - `, the scene `_-_`, and
 * the bare `_`. A dash glued to both words (`2-banme`, `Erai-raws`, `WEB-DL`) is part of the word,
 * never a separator.
 */
const NAME_SEPARATOR_RE = /\s+-+\s+|_+/;

/**
 * A segment that *opens* with an episode number: `01`, `01v2`, `01-03`, `01 [1080p]`, `03 (…)`.
 * The number has to end the segment or be followed by punctuation of that shape, which keeps
 * `1080p`, `1440x1080`, `22.Apr.2002` and `5.1` out: they are sizes and dates, not episodes.
 */
const LEADING_EPISODE_RE = /^(\d{1,4})(?:v\d{1,2})?(?:\s*[-~]\s*\d{1,4})?(?=$|[\s[(_])/;

/** The episode a segment opens with, or `null`; a four-digit year is a date, never an episode. */
const leadingEpisode = (segment: string): number | null => {
  const match = LEADING_EPISODE_RE.exec(segment.trim());
  if (match === null) return null;
  const episode = Number.parseInt(match[1]!, 10);
  return Number.isInteger(episode) && episode > 0 && episode < 1900 ? episode : null;
};

/** The first positive episode `parseRelease` reads from a name, or `null`. */
const parsedEpisode = (name: string): number | null => {
  for (const episode of parseRelease(name).episodes) {
    if (Number.isInteger(episode) && episode > 0) return episode;
  }
  return null;
};

/**
 * The scene CRC a name ends with (`… [D4505F66].mkv`). Eight hex characters are not an episode,
 * but `[E6ACF594]` reads as `E6` the moment a parser looks for an `E`-prefixed number, so the tag is
 * dropped before anything is read: it is a checksum, never a fact about the episode.
 */
const CRC_TAG_RE = /\s*\[[0-9a-f]{7,8}\](?=\.[^.]+$|$)/gi;

/**
 * The episode number a library file carries, or `null` (the scan's `no_episode`).
 *
 * The rule the whole library depends on: **the number comes from what follows a separator, or from
 * an `SxxEyy`-shaped marker — never from a number that is part of the series title.** A folder
 * called `Cyberpunk- Edgerunners 2` holds `Cyberpunk- Edgerunners 2 - 01`, `- 02`, `- Opening`, and
 * a whole-name read takes the title's `2` for the episode: the three files collapse onto one
 * episode (one registered, two duplicates). Reading the segment after the separator instead gives
 * 1, 2 and a refusal.
 *
 * Order, and why:
 *
 *   1. a structured marker (`S01E05`, `Episode 5`, `E05`, `05v2`) wins anywhere in the name;
 *   2. otherwise the *last* segment that opens with a number — the episode sits after the title,
 *      and a series literally named `86` still answers 3 for `86 - Eighty Six - 03`;
 *   3. a name with no separator at all (`Tokyo Revengers 06 [1080p]`) keeps the whole-name read, the
 *      only reading available for it; with a separator, a title number is never an episode.
 */
export const episodeOfFile = (filePath: string): number | null => {
  const base = path.basename(filePath).replace(CRC_TAG_RE, '');
  if (STRUCTURED_EPISODE_RE.test(base)) return parsedEpisode(base);

  const segments = base
    .replace(/\.[^.]+$/, '')
    .split(NAME_SEPARATOR_RE)
    .filter((segment: string) => segment.trim() !== '');
  if (segments.length <= 1) return parsedEpisode(base);

  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const episode = leadingEpisode(segments[index]!);
    if (episode !== null) return episode;
  }
  return null;
};
