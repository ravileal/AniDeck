import type { EpisodeDTO, EpisodeStatus } from '../../api/types';
import { isMoving, isWaitingInQueue, transferSentence } from '../../api/transfer';
import type { TransferVerdict } from '../../api/transfer';
import { hasAirDate, UNKNOWN_AIR_DATE_LABEL } from '../components/airDate';
import { episodeFailureReason } from './episodeFailure';
import { phaseLabel } from './episodePhaseLabel';

export { episodeFailureReason };
export { phaseLabel };

/**
 * The words the episode row uses for the tracker's own facts, moved out of the component so both
 * the status cell and any other screen read the same table.
 *
 * Everything here reads the api: a file decides whether there is a player and whether a timing can
 * be resumed, `watched` is a server marker independent of the file, the stopwatch is the
 * per-episode monitor flag. The row never invents a playable episode out of a stale torrent or a
 * progress row left behind by a deleted file (T45).
 */

/** Status column labels (tasks T9.17, T20.1), PT-BR because they are user-facing. */
export const EPISODE_STATUS_LABELS: Record<EpisodeStatus, string> = {
  imported: 'Baixado',
  downloading: 'Baixando',
  failed: 'Falhou',
  ready: 'Pronto para baixar',
  // `upcoming` is only the *not yet aired* half of the truth (T26.3): the label says what the row
  // is, and an aired row overrides it with a label the user can act on (T27).
  upcoming: 'Lançamento futuro',
  // The record's own name: `episodeStatusLabel` reads it through the airing axis (T26.3, T27).
  untracked: 'Não monitorado',
};

const EPISODE_STATUS_TONES: Record<
  EpisodeStatus,
  'success' | 'info' | 'warning' | 'neutral' | 'danger'
> = {
  imported: 'success',
  downloading: 'info',
  failed: 'danger',
  ready: 'warning',
  upcoming: 'neutral',
  untracked: 'neutral',
};

/**
 * `aired` is the only thing that separates a released episode from a future one on an unmonitored
 * series (every row of one is `untracked`, aired or not). An aired row is not a fact to read, it is
 * a promise the user can act on — the download — so it says the same thing a `ready` row says, and
 * the airing axis only decides the *future* label (T27). A closed series has no future row at all,
 * so every one of its rows reads through this table too.
 */
const AIRED_STATUS_LABELS: Partial<Record<EpisodeStatus, string>> = {
  upcoming: 'Pronto para baixar',
  untracked: 'Pronto para baixar',
};

/** The other half of the airing axis: a row that has not aired is a date, not a promise (T26.3). */
const FUTURE_STATUS_LABELS: Partial<Record<EpisodeStatus, string>> = {
  upcoming: EPISODE_STATUS_LABELS.upcoming,
  untracked: EPISODE_STATUS_LABELS.upcoming,
};

/**
 * A downloading episode the client is still holding in its download queue. The jump is deliberately
 * NOT part of this test: jumping moves the row to the front — the icons go back to play/download —
 * but the episode has not started downloading until the client says so (status 4), and the tag has
 * to keep telling the user it is still waiting. Only `transferOf` can end this wait.
 */
const isWaitingDownload = (
  episode: EpisodeDTO,
  transfer: TransferVerdict | null | undefined,
): boolean => episode.status === 'downloading' && isWaitingInQueue(transfer);

/** An aired row that is waiting for a download wears the same warning tone as `ready`. */
export const episodeStatusTone = (
  episode: EpisodeDTO,
  finished = false,
  transfer?: TransferVerdict | null,
): 'success' | 'info' | 'warning' | 'neutral' | 'danger' => {
  const tone = EPISODE_STATUS_TONES[episode.status];
  // A waiting download is not a warning: nothing is wrong, it just has not started yet.
  if (isWaitingDownload(episode, transfer)) return 'info';
  if (episode.status === 'downloading' && transfer !== null && transfer !== undefined) {
    // A transfer nobody confirms is a wait to look at, not a healthy download.
    if (transfer.kind === 'absent' || transfer.kind === 'stalled' || transfer.kind === 'arrived') {
      return 'warning';
    }
    if (transfer.kind === 'undetermined') return 'neutral';
  }
  // Only the two waiting statuses are neutral; an aired one is waiting for a download, not for the
  // calendar, so it takes the warning tone `ready` wears. A closed series (T27) has no future row,
  // so nothing of it waits for the calendar either.
  return (episode.aired === true || finished) && tone === 'neutral' ? 'warning' : tone;
};

/** `true` while the episode is still ahead of us: the status column shows a clock, not a promise. */
export const isFutureEpisode = (episode: EpisodeDTO, finished = false): boolean =>
  !finished &&
  episode.aired !== true &&
  (episode.status === 'upcoming' || episode.status === 'untracked');

/**
 * A pack replaces `Baixando` with the position of this episode inside it (`2 de 3`), which tells
 * the user where the torrent is without opening the modal (T9.17). The pack override runs before
 * the airing axis: an aired episode inside a pack is still downloading, so it keeps its position
 * (T26.3).
 */
const packLabel = (episode: EpisodeDTO): string | null => {
  const pack = episode.pack ?? null;
  if (episode.status !== 'downloading' || pack === null) return null;
  return `${pack.position} de ${pack.total}`;
};

/**
 * The airing axis: an aired row — and every row of a closed series (T27) — is a download to make,
 * not a date to read, while a row that has not aired keeps the calendar's word (T26.3) with a date
 * or an explicit "no date": `Lançamento futuro` is a promise, so it never prints without one.
 */
const airingLabel = (episode: EpisodeDTO, finished: boolean): string => {
  const aired = finished || episode.aired === true;
  const label = (aired ? AIRED_STATUS_LABELS : FUTURE_STATUS_LABELS)[episode.status];
  // A status this build never learned has no line: the row draws no chip, not an empty one.
  if (label === undefined) return EPISODE_STATUS_LABELS[episode.status] ?? '';
  return aired || hasAirDate(episode.airDate) ? label : UNKNOWN_AIR_DATE_LABEL;
};

/**
 * The label, in the order the row reads it: the player's verdict, the client's transfer evidence,
 * the pack, then the calendar.
 *
 * `transfer` is what the download client itself says about the covering torrent (`transferOf`). It
 * only speaks where `status` would claim a download — a `downloading` row whose torrent the client
 * does not hold is not downloading, and the row says so instead of printing "Baixando" over an idle
 * queue.
 *
 * T85: a transfer the client **proves is moving** answers `''`. Its share is not a sentence, and the
 * download button already carries it twice — the arc in its border and the `42%` inside it. Nothing
 * on this row prints `Baixando` or `faltam 12 min` beside that control; the cell draws no badge at
 * all, and the verdicts that are *not* progress (stopped, absent, unconfirmed, complete) keep their
 * sentence, because those are the ones the arc cannot say.
 */
export const episodeStatusLabel = (
  episode: EpisodeDTO,
  finished = false,
  transfer?: TransferVerdict | null,
): string => {
  const phase = phaseLabel(episode);
  if (phase !== null) return phase;
  // Waiting in the client's queue is its own word, ahead of the pack position: the episode has not
  // started, so "2 de 3" would claim a progress it does not have.
  if (isWaitingDownload(episode, transfer)) return 'Fila de download';
  if (episode.status === 'downloading' && transfer !== null && transfer !== undefined) {
    const sentence = transferSentence(transfer);
    if (sentence !== null) return isMoving(transfer) ? (packLabel(episode) ?? '') : sentence;
  }
  return packLabel(episode) ?? airingLabel(episode, finished);
};

/** The one line that explains a preparation failure, per note the playback route reported (T47). */
const FAILURE_NOTES: Readonly<Record<string, string>> = {
  player_unreachable: 'O player não respondeu; o arquivo está no disco.',
  player_refused: 'O player não conseguiu abrir o arquivo.',
  file_missing: 'O arquivo não está mais no disco.',
};

/**
 * The one line that explains a preparation failure (T47): the row says *what* happened, this says
 * *why*, and both come from the api — the screen never guesses a reason for a file it cannot see.
 * `reason` may be the playback route's comma-separated note list, so every note is considered.
 */
export const playerFailureReason = (reason: string | null | undefined): string | null => {
  const notes = (reason ?? '')
    .split(',')
    .map((note) => note.trim())
    .filter((note) => note !== '');
  const known = notes.map((note) => FAILURE_NOTES[note]).find((sentence) => sentence !== undefined);
  return known ?? null;
};
