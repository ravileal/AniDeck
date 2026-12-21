/**
 * The card's words, as data (T83 §2 and §4).
 *
 * Two defects of the reviewed bundle are the reason this module exists, and both are about what
 * reaches the sofa:
 *
 * 1. **A future episode with no date**, and `Em breve` twice in the same accessible name: the orb
 *    said it, the screen appended it again.
 * 2. **Internal codes on screen.** The viewer read `Falhou: player_unavailable` and
 *    `download_failed` — the api's vocabulary, not a sentence. A code is a fact a log needs and a
 *    viewer must never see; every failure the card prints comes from here, and the code itself is
 *    only ever painted as a `data-*` attribute.
 *
 * Pure: no React, no clock, no locale switch beyond the device's own calendar.
 */

/** The generic sentence for a failure nobody mapped: still a sentence, never a code. */
export const FALLBACK_FAILURE_COPY = 'Não foi possível concluir esta ação.';

/** Spec 58: neutral copy for a file whose playback readiness is not proven yet. */
export const UNVERIFIED_COPY = 'Ainda não verificado';
export const UNVERIFIED_TAG = 'não verificado';
export const VERIFYING_TAG = 'verificando';
export const PLAYER_UNAVAILABLE_TAG = 'player indisponível';
export const FILE_MISSING_TAG = 'arquivo ausente';

/**
 * One sentence per reason the api can send.
 *
 * Grouped by what the viewer can *do* about it, because that is the only distinction that helps:
 * a player that did not answer, a file that is not there, nothing to grab, and a download that
 * broke. Two reasons that read the same would be a mapping nobody needed.
 */
const FAILURE_COPY: Readonly<Record<string, string>> = Object.freeze({
  // The player could not be reached or could not open the file (T47 probes and T71 preparation).
  player_unavailable: 'O player não conseguiu abrir este episódio.',
  player_unverified: 'Este episódio ainda não foi verificado pelo player.',
  player_unreachable: 'O player não respondeu.',
  player_refused: 'O player recusou este arquivo.',
  player_not_ready: 'O player ainda está preparando este arquivo.',
  // The bytes the row talks about are not on disk.
  file_missing: 'O arquivo deste episódio não está mais no disco.',
  no_file: 'O arquivo deste episódio não está mais no disco.',
  // Nothing to grab.
  no_release: 'Nenhum lançamento encontrado para este episódio.',
  release_blocked: 'O lançamento deste episódio está bloqueado.',
  magnet_unavailable: 'Este episódio não tem link de download.',
  indexers_unavailable: 'Os indexadores não responderam; tente de novo em instantes.',
  // The download itself.
  download_failed: 'O download deste episódio falhou.',
  grab_failed: 'Não foi possível enviar este episódio para download.',
  import_failed: 'O arquivo baixou, mas não foi colocado na biblioteca.',
});

/** The viewer's sentence for a failure reason, whatever code the api used. */
export function failureCopy(reason: string | null | undefined): string {
  const code = typeof reason === 'string' ? reason.trim() : '';
  if (code === '') return FALLBACK_FAILURE_COPY;
  return FAILURE_COPY[code] ?? FALLBACK_FAILURE_COPY;
}

/**
 * The sentence for a row with **no file and nothing downloading**: the api's reason, in words.
 *
 * A code is a log fact (T83 §4). `no_download` is the common one here — the tracker holds the
 * episode, the indexers know it, and nobody is fetching it — and it used to reach the sofa raw.
 * An unmapped reason falls back to `sem arquivo`, which is true of every row that gets here.
 */
const MISSING_COPY: Readonly<Record<string, string>> = Object.freeze({
  no_download: 'Nada está baixando este episódio.',
  no_release: 'Nenhum lançamento encontrado para este episódio.',
  file_missing: 'O arquivo deste episódio não está mais no disco.',
  player_refused: 'O player recusou este arquivo.',
  player_unavailable: 'O player não conseguiu abrir este episódio.',
});

export function missingCopy(reason: string | null | undefined): string {
  const code = typeof reason === 'string' ? reason.trim() : '';
  if (code === '') return 'sem arquivo';
  return MISSING_COPY[code] ?? 'sem arquivo';
}

/** `dd/mm`, on the device's own calendar — the same day the viewer would read anywhere else. */
const DAY_MONTH = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' });

/** The day and month of an air date, or `null` when the date cannot be read. */
export function airDateLabel(airDate: string | null): string | null {
  if (airDate === null || airDate.trim() === '') return null;
  const at = Date.parse(airDate);
  if (!Number.isFinite(at)) return null;
  return DAY_MONTH.format(new Date(at));
}

/** `Em breve · 27/11` — the one sentence a row that has not aired prints, date included. */
export function upcomingNote(airDate: string | null): string {
  const label = airDateLabel(airDate);
  return label === null ? 'Em breve' : `Em breve · ${label}`;
}
