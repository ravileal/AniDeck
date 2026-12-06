import type { TvEpisodeRow } from './row';
import type { EpisodeCardState } from './state';

/** The one status word the still paints (lane tv-status-tags), with the hue its stylesheet reads. */
export type EpisodeStatusTone = 'danger' | 'progress' | 'soon' | 'success' | 'neutral';
export interface EpisodeStatusTag {
  text: string;
  tone: EpisodeStatusTone;
}

/** The two facts about the screen, not the episode, that outrank the row's own state. */
export interface StatusTagRemoval {
  active: boolean;
}
export interface StatusTagPending {
  phase: 'queuing' | 'waiting' | 'error';
  action?: 'watch' | 'download' | 'cancel' | 'monitor';
}

/**
 * The words of a row whose bytes are (or will be) on the way.
 *
 * `baixando N%` is printed only when the download client's own sample proves bytes are moving;
 * every other in-flight shape (the api's `queued`/`preparing` hand-over, a torrent with no sample,
 * a stalled torrent, the importer holding a finished torrent) reads `processando`, so the badge
 * never claims a transfer nobody proved. The front's sample has no peers/speed field, so the badge
 * cannot carry them; the percentage is the one number the sample really has.
 */
const inFlightTag = (state: EpisodeCardState): EpisodeStatusTag | null => {
  if (state.kind === 'downloading') {
    if (state.transfer.kind !== 'moving') return { text: 'processando', tone: 'progress' };
    return {
      text: state.transfer.percent === null ? 'baixando' : `baixando ${state.transfer.percent}%`,
      tone: 'progress',
    };
  }
  if (state.kind === 'preparing') return { text: 'processando', tone: 'progress' };
  return null;
};

/** The words of a row whose own state already says everything (or of a row out of options). */
const settledTag = (row: TvEpisodeRow, state: EpisodeCardState): EpisodeStatusTag => {
  switch (state.kind) {
    case 'removing':
      return { text: 'removendo', tone: 'danger' };
    case 'failed':
      return { text: 'falhou', tone: 'danger' };
    case 'upcoming':
      return row.monitored
        ? { text: 'aguardando lançamento', tone: 'soon' }
        : { text: 'pronto para agendar', tone: 'soon' };
    case 'downloaded':
    case 'unanswered':
      return { text: 'baixado', tone: 'success' };
    default:
      return { text: 'pronto para baixar', tone: 'neutral' };
  }
};

/**
 * The one visible status word of a row, in the owner's vocabulary.
 *
 * The union is exclusive, so only the removal and a cancellation in flight can compete with the
 * state itself — and they own the row while they run. Priority: `removendo` > `cancelando` >
 * `falhou` > `baixando`/`processando` > `aguardando lançamento`/`pronto para agendar` > `baixado` >
 * `pronto para baixar`.
 */
export function statusTagOf(
  row: TvEpisodeRow,
  context: { removal: StatusTagRemoval; pending: StatusTagPending | null; confirming?: boolean },
): EpisodeStatusTag {
  if (context.removal.active) return { text: 'removendo', tone: 'danger' };
  const pending = context.pending;
  const canceling =
    context.confirming === true ||
    (pending !== null && pending.action === 'cancel' && pending.phase !== 'error');
  if (canceling) return { text: 'cancelando', tone: 'progress' };
  return inFlightTag(row.card) ?? settledTag(row, row.card);
}

/** The removal's own two words: after the delete the row is `removido`, while it runs, `removendo`. */
const REMOVAL_WORDS = ['removido', 'removendo'] as const;

/**
 * Adds the badge to the accessible name exactly once.
 *
 * A sentence that already carries the same word (`Por que S04E01 falhou`) is not repeated; every
 * other row hears the tag it paints. The removal is the one case with two words for one fact: in the
 * undo window the label already says `removido`, so appending the badge's `removendo` would make the
 * viewer hear `removido, removendo` in the same breath. Either removal word counts as carrying it.
 */
export function withStatusTag(label: string, tag: EpisodeStatusTag): string {
  const spoken = label.toLowerCase();
  const carriesTag = spoken.includes(tag.text.toLowerCase());
  const carriesRemoval =
    tag.text === 'removendo' && REMOVAL_WORDS.some((word) => spoken.includes(word));
  return carriesTag || carriesRemoval ? label : `${label}, ${tag.text}`;
}
