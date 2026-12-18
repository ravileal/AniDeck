/**
 * The small vocabulary every other contract module speaks: states, verdicts and the runtime config.
 * The AniList reads live in `./metadata`, one file per resource like the rest of this folder.
 */

/** `IMPORT_MODE` (contracts §Runtime configuration). */
export type ImportMode = 'copy' | 'hardlink' | 'auto';

/**
 * Queue state machine states (contracts §DTOs, `QueueItemDTO.state`). `swapped` is terminal for
 * one torrent: the tracker dropped it and moved the chain to the next candidate (T28.4).
 */
export type QueueState =
  | 'queued'
  | 'published'
  | 'downloading'
  | 'importing'
  | 'imported'
  | 'failed'
  | 'cancelled'
  | 'swapped';

/**
 * What a row is doing, as the screens read it (T71): the pipeline state with the player's
 * preparation leg folded in — `queued → preparing → downloading → importing → imported`, plus
 * `failed` (with a reason), `cancelled` and `swapped`. The api derives it; the web never does.
 */
export type QueuePhase =
  | 'queued'
  | 'preparing'
  | 'downloading'
  | 'importing'
  | 'imported'
  | 'failed'
  | 'cancelled'
  | 'swapped';

/**
 * The same eight phases as values, for the readers that validate a payload: a token outside the list
 * is "this api does not say", never a phase the screens have to guess at (T71).
 */
export const QUEUE_PHASES: readonly QueuePhase[] = [
  'queued',
  'preparing',
  'downloading',
  'importing',
  'imported',
  'failed',
  'cancelled',
  'swapped',
];

/**
 * Why the tracker dropped a torrent and asked for the next candidate (T28.4, wire vocabulary):
 * the three verdicts that always condemn a torrent, an incomplete `stopped`, and the chain running
 * out of candidates. Written only by the watchdog's swap service.
 */
export type QueueSwapReason = 'no_peers' | 'idle' | 'missing' | 'stopped' | 'no_candidate';

/**
 * The hub's `torrent-health` verdicts (api `TORRENT_HEALTH_VERDICTS`), all six: only three accuse
 * a torrent on their own; `healthy`/`complete` are good news and `stopped` depends on the percent.
 */
export type TorrentHealthVerdict =
  'healthy' | 'no_peers' | 'idle' | 'complete' | 'stopped' | 'missing';

/** Scorer verdict: `unsure` is surfaced to the user, never auto-grabbed. */
export type ReleaseVerdict = 'accepted' | 'rejected' | 'unsure';

/** Subtitle signal produced by the release-title parser. */
export type SubtitleVerdict = 'ptbr' | 'multi' | 'eng' | 'raw' | 'unknown';

/** `GET /health` — 200 healthy / 503 unhealthy; dependency failures are reported, never thrown. */
export interface HealthResponseDTO {
  status: 'ok' | 'unhealthy';
  db: 'ok' | 'down';
  hub: 'ok' | 'down';
  version: string;
}

/** `GET /config` — the non-secret subset the shell renders. */
export interface ConfigResponseDTO {
  libraryPath: string;
  downloadsPath: string;
  hubUrl: string;
  importMode: ImportMode;
  version: string;
  indexers: string[];
}
