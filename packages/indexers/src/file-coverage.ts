/**
 * What a torrent's own file list proves about the episodes inside it (T18.2).
 *
 * A pack's title names the season; its file list names the episodes. The reader below turns that
 * list into episode numbers so selection can answer "does this pack cover episode 28?" from the
 * files instead of from "it is a pack, so it covers everything".
 *
 * Only **markers** count (`S01E03`, `E03`/`EP03`, ` - 03`, `第03話`). A bare number is never an
 * episode: `1080p`, `x265`, `10bit` and a CRC all carry digits, and a `\d+` sweep would read them
 * as episodes. Bonus files (`NCOP`, `Special`, a trailer) are skipped even when they carry a
 * marker. Nothing here knows the season the caller cares about: `S02E03` still reads episode 3, and
 * a caller that owns the season (the selection rule) decides whether the file belongs to it.
 *
 * Pure and deterministic: no clock, no IO, no cache.
 */
import type { ParsedRelease } from './parse.js';

/** Episodes are reads from video files only; a subtitle list or a `.torrent` proves nothing. */
const VIDEO_FILE_RE = /\.(?:mkv|mp4|m4v|avi|mov|webm|ts|m2ts)$/i;

/** The cap on one list's coverage; larger lists are truncated after sorting. */
const FILE_COVERAGE_LIMIT = 400;

/**
 * A bonus/non-episode file name. The tokens are matched as whole words so `ONA` is not read out of
 * `Sonata` and `PV` is not read out of a CRC; a plural (`Specials`, `Previews`) stays the same file.
 */
const BONUS_FILE_RE = new RegExp(
  `(?<![A-Za-z0-9])(?:${[
    'ncop',
    'nced',
    'creditless',
    'pv',
    'trailer',
    'teaser',
    'special',
    'ova',
    'oad',
    'ona',
    'menu',
    'preview',
  ].join('|')})s?(?![A-Za-z0-9])`,
  'i',
);

/**
 * Episode markers, in the order `fileNamesEpisode` already uses. The first one that matches a file
 * wins; a bare number, a resolution or a codec never does.
 */
const EPISODE_MARKERS: readonly RegExp[] = [
  // `S01E03` / `S02EP03`: the season is read but not filtered (the caller owns the season).
  /\bS\d{1,2}\s*E(?:P)?\s*0*(\d{1,4})(?!\d)/i,
  // `E03` / `EP03`, bounded by a non-alphanumeric on the left and a non-digit on the right.
  /(?<![A-Za-z0-9])E(?:P)?\s*0*(\d{1,4})(?!\d)/i,
  // ` - 03`, the whitespace-dash form a scene release uses inside its file names.
  /(?:^|\s)-\s*0*(\d{1,4})(?!\d)/,
  // `第03話` / `第03话`.
  /第\s*0*(\d{1,4})\s*[話话]/,
];

/** The basename of a path, with both separators on purpose (a page may list either). */
function basename(file: string): string {
  const parts = file.trim().split(/[\\/]/);
  return parts[parts.length - 1] ?? '';
}

/** The episode one file name states, or `null` when no marker names one. */
function markerEpisode(name: string): number | null {
  for (const marker of EPISODE_MARKERS) {
    const match = marker.exec(name);
    if (match === null) continue;
    const episode = Number.parseInt(match[1] ?? '', 10);
    if (Number.isInteger(episode) && episode > 0) return episode;
  }
  return null;
}

/**
 * Episodes the torrent's own file list names, sorted and unique; `[]` when it does not prove a pack.
 *
 * Fewer than two episodes is not coverage: a one-file list is a single-episode release, not a claim
 * about a whole season.
 */
export function episodesFromFileNames(files: readonly string[]): number[] {
  const episodes = new Set<number>();
  for (const file of files) {
    const name = basename(file);
    if (!VIDEO_FILE_RE.test(name)) continue;
    if (BONUS_FILE_RE.test(name)) continue;
    const episode = markerEpisode(name);
    if (episode !== null) episodes.add(episode);
  }

  const sorted = [...episodes].sort((left, right) => left - right).slice(0, FILE_COVERAGE_LIMIT);
  return sorted.length < 2 ? [] : sorted;
}

/**
 * The same coverage written onto a parsed pack; every other field, and the score, untouched.
 *
 * Only an unnumbered pack/batch is filled: a numbered release already states its episodes, and a
 * one-file release is never promoted to a pack. Coverage is not a price, so `reasons` and
 * `confidence` stay exactly as the title left them.
 */
export function withFileCoverage(parsed: ParsedRelease, files: readonly string[]): ParsedRelease {
  const isCoverable =
    parsed.episodes.length === 0 && (parsed.isSeasonPack === true || parsed.isBatch === true);
  if (!isCoverable) return parsed;
  return { ...parsed, episodes: episodesFromFileNames(files) };
}
