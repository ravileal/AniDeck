import type { EpisodeDTO, EpisodeStatus } from '../../api/types';
import { isMoving, transferSentence } from '../../api/transfer';
import type { TransferVerdict } from '../../api/transfer';
import { hasAirDate, UNKNOWN_AIR_DATE_LABEL } from '../components/airDate';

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

/** An aired row that is waiting for a download wears the same warning tone as `ready`. */
export const episodeStatusTone = (
  episode: EpisodeDTO,
  finished = false,
  transfer?: TransferVerdict | null,
): 'success' | 'info' | 'warning' | 'neutral' | 'danger' => {
  const tone = EPISODE_STATUS_TONES[episode.status];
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

/** The player's own verdict, which wins over every other label (T47/T71); `null` when it has none. */
const phaseLabel = (episode: EpisodeDTO): string | null => {
  // T47: a file in the library that the player could not open is a *preparation* failure, not a
  // download one — the two states need different words, or the user re-downloads a file that is
  // already there. It wins over every other label: `status` is the download's own word.
  if (episode.playback?.state === 'player_unavailable') return 'Falha no preparo';
  // T71: the download exists but the player is still accepting the torrent. The row says what is
  // happening instead of "Baixando" — the bytes are not being fetched yet — and it is never an
  // error: a failure is the phase `failed`, which the api reports with its own reason.
  const phase = episode.download?.phase ?? null;
  if (phase === 'preparing') return 'Preparando o download';
  // Only a *preparation* failure is the player's: a `failed` row with no `prepareError` is the
  // download or the importer, and keeps its own word.
  if (phase === 'failed' && (episode.download?.prepareError ?? null) !== null) {
    return 'Player não aceitou';
  }
  return null;
};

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
  if (label === undefined) return EPISODE_STATUS_LABELS[episode.status];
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
 */
export const episodeStatusLabel = (
  episode: EpisodeDTO,
  finished = false,
  transfer?: TransferVerdict | null,
): string => {
  const phase = phaseLabel(episode);
  if (phase !== null) return phase;
  if (episode.status === 'downloading' && transfer !== null && transfer !== undefined) {
    const sentence = transferSentence(transfer);
    if (sentence !== null) return isMoving(transfer) ? (packLabel(episode) ?? sentence) : sentence;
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
