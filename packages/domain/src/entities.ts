/**
 * Entities — the shared vocabulary of every later package (contracts §DTOs, plan §4).
 *
 * Shapes mirror `docs/contracts.md` field-for-field and in camelCase, because the api boundary is
 * camelCase and the repositories hand these objects straight to the controllers. Immutability is
 * expressed with `readonly` properties: every state change produces a new object (see
 * `applyTransition`), and arrays stay `string[]`/`number[]` so a repository can build them without
 * a copy at the JSON boundary.
 *
 * Timestamps are ISO-8601 UTC with milliseconds (`2026-10-30T03:00:00.000Z`), never `Date`.
 */
import type { QueueState } from './queue-state.js';

/** AniList media formats the tracker cares about (F7). */
export type MediaFormat = 'TV' | 'MOVIE' | 'OVA' | 'ONA' | 'SPECIAL' | 'MUSIC';

/** A tracked series (`SeriesDTO`). `anilistId` is the natural key, `id` the local one. */
export interface Series {
  readonly id: number;
  readonly anilistId: number;
  readonly malId: number | null;
  readonly titleRomaji: string;
  readonly titleEnglish: string | null;
  readonly titleNative: string | null;
  readonly synonyms: string[];
  readonly format: string;
  readonly year: number | null;
  readonly episodesTotal: number | null;
  readonly rootFolder: string;
  readonly monitored: boolean;
  /** AniList cover URL; `null` for series created before the field existed. */
  readonly coverImage: string | null;
  readonly createdAt: string;
}

/** The single file backing an episode (`EpisodeFileDTO`). */
export interface EpisodeFile {
  readonly id: number;
  readonly episodeId: number;
  readonly path: string;
  readonly size: number;
  readonly quality: string | null;
  readonly releaseGroup: string | null;
  readonly importedAt: string;
}

/** One episode of a series (`EpisodeDTO`); `file` is `null` until the importer places it. */
export interface Episode {
  readonly id: number;
  readonly seriesId: number;
  readonly season: number;
  readonly number: number;
  readonly title: string | null;
  readonly airDate: string | null;
  readonly monitored: boolean;
  readonly hasFile: boolean;
  readonly file: EpisodeFile | null;
}

/** Subtitle signal of a release (plan §6, T3.3 rules). `[CR]` alone is `eng`, not `ptbr` (F2). */
export type SubtitleVerdict = 'ptbr' | 'multi' | 'eng' | 'raw' | 'unknown';

/** Vertical resolution the parser recognises; `null` when the title does not say. */
export type ReleaseResolution = '480p' | '720p' | '1080p' | '2160p';

/** Video source family the parser recognises; `null` when the title does not say. */
export type ReleaseSource = 'BD' | 'WEB' | 'TV' | 'DVD';

/** Codec family the parser recognises; `null` when the title does not say. */
export type ReleaseCodec = 'h264' | 'h265' | 'av1';

/** Language tracks named in the title. `multi` = several tracks shipped in one file. */
export type AudioTrack = 'jpn' | 'eng' | 'ptbr' | 'multi';

/**
 * A release title after parsing (`releases.parsed`, T3.3). Deliberately data-only: the parser owns
 * the rules, the scorer and the importer only read fields.
 */
export interface ParsedRelease {
  readonly resolution: ReleaseResolution | null;
  readonly source: ReleaseSource | null;
  readonly codec: ReleaseCodec | null;
  readonly audio: AudioTrack[];
  /** Release group from `[Group]` or a `-GROUP` suffix; never guessed from a plain word. */
  readonly group: string | null;
  readonly season: number | null;
  /** Episode numbers covered, in ascending order; `[]` when the title names none. */
  readonly episodes: number[];
  readonly isSeasonPack: boolean;
  readonly isBatch: boolean;
  /** `v2`, `v3`… re-encode counter; `1` for the original release. */
  readonly version: number;
  readonly subs: SubtitleVerdict;
  /** Parser self-assessment, `0..1`; low values are surfaced, never hidden. */
  readonly confidence: number;
}

/** Scoring verdict (`ReleaseDTO.verdict`). `unsure` is shown to the user, never auto-grabbed. */
export type ReleaseVerdict = 'accepted' | 'rejected' | 'unsure';

/**
 * A parsed release with its score (T3.3). `rejectedReason` is set only when `verdict` is
 * `rejected`; `reasons` always explains the score and is what the UI lists under a result.
 */
export interface ScoredRelease {
  readonly score: number;
  readonly verdict: ReleaseVerdict;
  readonly rejectedReason: string | null;
  readonly reasons: string[];
}

/** A search result row (`ReleaseDTO`), ephemeral with a 7-day TTL. */
export interface Release extends ScoredRelease {
  readonly id: number;
  readonly seriesId: number;
  readonly indexer: string;
  readonly title: string;
  readonly guid: string;
  readonly infoHash: string | null;
  readonly size: number;
  readonly seeders: number;
  readonly category: string | null;
  readonly parsed: ParsedRelease;
  readonly fetchedAt: string;
}

/**
 * One edge of a queue item's history. `from` is `null` only for the creation row; `eventId` is the
 * hub event that caused the move (`null` when no event was published, e.g. a user cancel).
 */
export interface QueueTransition {
  readonly from: QueueState | null;
  readonly to: QueueState;
  readonly eventId: number | null;
  readonly at: string;
}

/**
 * A grab in flight (`QueueItemDTO`). `id` doubles as `download_id` in every hub payload, which is
 * why it is the uuid rather than a number.
 *
 * `transitions` is required here (the state machine appends to it) even though the DTO marks it
 * optional: list responses may omit it, the domain object never can.
 */
export interface QueueItem {
  readonly id: string;
  readonly seriesId: number;
  readonly releaseId: number | null;
  readonly season: number;
  readonly episodes: number[];
  readonly magnet: string | null;
  readonly torrentUrl: string | null;
  readonly infoHash: string | null;
  readonly state: QueueState;
  /** Incremented only by `failed -> queued` (plan §4 retry). */
  readonly attempts: number;
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly transitions: QueueTransition[];
}
