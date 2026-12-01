import { ApiError } from '../../../api/client';
import { episodeFailureNotice } from '../../../api/series';
import type { EpisodeFailureNotice } from '../../../api/series';
import type { TvDownloadSnapshot } from '../../tvSeriesApi';

/**
 * «Assistir enquanto baixa»: the wait, its budget, and what the download's snapshot means (T40 §6,
 * T53, T71).
 *
 * The snapshot arrives by push (`event: queue` on `GET /api/v1/queue/stream`) and the fallback poll
 * feeds the very same shape, so the verdict has one source whichever path delivered it. Two
 * questions are answered here, and they are deliberately different: *is the player open yet*
 * (`watchPollVerdict`) and *why not, in words a viewer on a sofa can act on*
 * (`watchFailureReason`).
 */

/**
 * The wait's budget: 2 min, whatever the verdict is fed by.
 *
 * The snapshot itself arrives by push now, so this is the only clock the happy path pays. The budget
 * is a single `setTimeout` on the screen and it never fetches — it just ends a wait the queue stopped
 * talking about.
 */
export const WATCH_POLL_TIMEOUT_MS = 120_000;

/**
 * The cadence of the *fallback* `GET …/download`, used only while the SSE is not live (the relay
 * reports `hub: down`/`reconnecting`, or the connection itself is closed). Slow on purpose: it is
 * a safety net for a stream that is not delivering, not a competing source of truth.
 */
export const WATCH_FALLBACK_POLL_MS = 15_000;

export type WatchVerdict = 'wait' | 'ready' | 'failed';

/**
 * The wait's sentence when the budget ran out with the queue still saying nothing terminal.
 *
 * It is the only reason the screen can state without a row behind it, and it is deliberately the
 * last resort of `watchFailureReason`: everything the api *does* say about the row wins.
 */
export const WATCH_TIMEOUT_MESSAGE = 'o player não liberou a tempo';

/** Whether the 2 min budget is spent. */
const budgetSpent = (elapsedMs: number): boolean =>
  Number.isFinite(elapsedMs) && elapsedMs >= WATCH_POLL_TIMEOUT_MS;

/**
 * The verdict the row's preparation phase already states (T71), when it states one.
 *
 * `preparing` is a *wait*, never a failure and never the end of the wait — the submission answered
 * before the player did, on purpose, and the player is still accepting the torrent. `downloading` is
 * the moment to read `/playback` and open: a download still being fetched is playable live.
 */
function phaseVerdict(phase: TvDownloadSnapshot['phase'], elapsedMs: number): WatchVerdict | null {
  if (phase === 'preparing') return budgetSpent(elapsedMs) ? 'failed' : 'wait';
  if (phase === 'downloading') return 'ready';
  if (phase === 'failed') return 'failed';
  return null;
}

/**
 * The verdict the queue state states, when the phase said nothing.
 *
 * `swapped` is deliberately *not* a failure (T40): it is the watchdog dropping this torrent and
 * walking to the next candidate — the chain is still trying. `queued` is a download in flight too.
 * `imported` is not ready here: see `watchFailureReason` (T53, an imported row that outlived its
 * file).
 */
function stateVerdict(state: TvDownloadSnapshot['state']): WatchVerdict | null {
  if (state === 'imported') return 'failed';
  if (state === 'failed' || state === 'cancelled') return 'failed';
  return null;
}

/**
 * What the latest snapshot of the download means.
 *
 * `ready` is the moment the importer placed the library file (`file` present, state `imported`):
 * from then on `/playback` answers `mode:"file"` and the player can be opened. `failed` covers the
 * terminal queue states and the 2 min budget running out. A `null` snapshot (no row for the episode
 * yet, or the REST 404 `no_download` of a row that swapped or cancelled) is not a failure by itself:
 * the budget decides.
 */
export function watchPollVerdict(
  snapshot: TvDownloadSnapshot | null,
  elapsedMs: number,
): WatchVerdict {
  if (snapshot !== null && snapshot.hasFile) return 'ready';
  const fromPhase = phaseVerdict(snapshot?.phase ?? null, elapsedMs);
  if (fromPhase !== null) return fromPhase;
  const fromState = stateVerdict(snapshot?.state ?? null);
  if (fromState !== null) return fromState;
  return budgetSpent(elapsedMs) ? 'failed' : 'wait';
}

/** The player's own refusal, in the viewer's words (T71). */
function prepareSentence(prepare: string): string {
  if (prepare === 'player_disabled') return 'o player está desligado no tracker';
  if (prepare === 'magnet_unavailable') return 'o release não tem magnet para o player';
  return 'o player não aceitou o torrent';
}

/**
 * Why the wait ended without the player, in words a viewer on a sofa can act on (T40 §6).
 *
 * The api already knows: a user cancellation writes `cancelled_by_user`, the importer writes
 * `import_failed` (or its own message), and the swap watchdog writes `torrent_swapped:<verdict>`.
 * Before this function the screen threw that away and said "o player não liberou a tempo" for all of
 * them, which is both untrue (nothing timed out) and useless (the viewer may have cancelled it).
 *
 * A `null` snapshot, or one whose state is not terminal, is the budget: the queue genuinely stopped
 * talking about the row.
 */
export function watchFailureReason(snapshot: TvDownloadSnapshot | null): string {
  const prepare = (snapshot?.prepareError ?? '').trim();
  // T71: the player's own refusal is a sentence of its own — the download is fine, the player is
  // what did not accept the torrent, and that is exactly what the `preparing → failed` leg records.
  if (prepare !== '') return prepareSentence(prepare);

  const state = snapshot?.state ?? null;
  const error = (snapshot?.lastError ?? '').trim();
  return statedSentence(state, snapshot?.hasFile === true, error) ?? terminalSentence(state, error);
}

/** The reasons the api states outright, in the order the screen prints them. */
function statedSentence(
  state: TvDownloadSnapshot['state'],
  hasFile: boolean,
  error: string,
): string | null {
  if (state === 'cancelled' || error === 'cancelled_by_user') return 'download cancelado';
  // T53: the settled row that outlived its file. It is not a timeout and not an importer error:
  // the download finished and there is nothing in the library to play, so asking again is the next
  // step (the row's own `Baixar` now works).
  if (state === 'imported' && !hasFile) return 'o download terminou sem arquivo';
  if (error.includes('no_peers')) return 'release sem peers';
  if (/import/i.test(error)) return 'erro ao importar o arquivo';
  return null;
}

/** A terminal row reports the api's own error; a row that is not terminal is the budget. */
function terminalSentence(state: TvDownloadSnapshot['state'], error: string): string {
  if (state !== 'failed' && state !== 'swapped' && error === '') return WATCH_TIMEOUT_MESSAGE;
  if (error === '') return 'o download falhou';
  return `o download falhou: ${error.replace(/^torrent_swapped:/, '')}`;
}

/**
 * Why `POST …/watch` did not start a wait, as the **shared** per-reason notice (T53).
 *
 * Before this function the screen collapsed every 409 into "a fila já tem este download", so an
 * unmonitored episode and a blocklisted release both blamed a queue that had nothing to do with
 * them — the measured complaint. The table itself is `episodeFailureNotice`, the one the library
 * card renders, so a reason can never be two different sentences on two screens, and the caller
 * decides how much of it a 10-foot row prints (`title` on the row, `description` under it).
 */
export function watchStartNotice(
  status: number | null,
  code: string | null,
  message = '',
): EpisodeFailureNotice {
  return episodeFailureNotice(new ApiError(status ?? 0, code ?? '', message));
}
