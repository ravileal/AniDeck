import { FILE_MISSING_TAG, PLAYER_UNAVAILABLE_TAG, UNVERIFIED_TAG, VERIFYING_TAG } from './copy';
import type { TvEpisodeRow } from './row';
import type { EpisodeCardState } from './state';

/** The one status word the still paints (lane tv-status-tags), with the hue its stylesheet reads. */
export type EpisodeStatusTone = 'danger' | 'progress' | 'soon' | 'success' | 'neutral';
export interface EpisodeStatusTag {
  text: string;
  tone: EpisodeStatusTone;
}

/** One word for a handed-over download with no proven bytes; both tag sources read it (S28). */
export const INICIANDO_DOWNLOAD_COPY = 'Iniciando download';

/** The two facts about the screen, not the episode, that outrank the row's own state. */
export interface StatusTagRemoval {
  active: boolean;
}
export interface StatusTagPending {
  phase: 'queuing' | 'waiting' | 'error';
  action?: 'watch' | 'download' | 'cancel' | 'monitor';
}

/**
 * The words of a row whose bytes are (or will be) on the way: a proven share prints `baixando N%`,
 * while the hand-over shapes (queued/preparing, no sample) read `Iniciando download` — the badge
 * never claims a transfer nobody proved.
 */
const inFlightTag = (state: EpisodeCardState): EpisodeStatusTag | null => {
  if (state.kind === 'downloading') {
    const percent = state.transfer.percent;
    const hasEvidence = state.transfer.kind === 'moving' || (percent !== null && percent > 0);
    if (!hasEvidence) return { text: INICIANDO_DOWNLOAD_COPY, tone: 'progress' };
    return { text: percent === null ? 'baixando' : `baixando ${percent}%`, tone: 'progress' };
  }
  if (state.kind === 'preparing') return { text: INICIANDO_DOWNLOAD_COPY, tone: 'progress' };
  return null;
};

/** The alert word of a failed row with a file on disk: missing file vs unavailable player. */
export const failedFileTag = (reason: string | null | undefined): EpisodeStatusTag => ({
  text:
    reason === 'file_missing' || reason === 'no_file' ? FILE_MISSING_TAG : PLAYER_UNAVAILABLE_TAG,
  tone: 'danger',
});

/** The words of a row whose own state already says everything (or of a row out of options). */
const settledTag = (row: TvEpisodeRow, state: EpisodeCardState): EpisodeStatusTag => {
  switch (state.kind) {
    case 'removing':
      return { text: 'removendo', tone: 'danger' };
    case 'failed':
      // Spec 58: a file row whose player is unavailable is an alert in words, never success; a
      // vanished file keeps its own word instead of blaming the player (M-1).
      return state.hasFile === true
        ? failedFileTag(state.reason)
        : { text: 'falhou', tone: 'danger' };
    case 'upcoming':
      return row.monitored
        ? { text: 'aguardando lançamento', tone: 'soon' }
        : { text: 'pronto para agendar', tone: 'soon' };
    case 'downloaded':
      return { text: 'baixado', tone: 'success' };
    case 'unanswered':
      return { text: UNVERIFIED_TAG, tone: 'neutral' };
    default:
      return { text: 'pronto para baixar', tone: 'neutral' };
  }
};

/**
 * The one visible status word of a row, in the owner's vocabulary.
 *
 * The union is exclusive, so only the removal and a confirmed cancellation in flight can compete
 * with the state itself — and they own the row while they run. An open confirmation question
 * (`confirming`) only arms the button; it is not a cancellation. Priority: `removendo` > `cancelando` >
 * `falhou` > `baixando`/`Iniciando download` > `aguardando lançamento`/`pronto para agendar` > `baixado` >
 * `pronto para baixar`.
 */
export function statusTagOf(
  row: TvEpisodeRow,
  context: { removal: StatusTagRemoval; pending: StatusTagPending | null; confirming?: boolean },
): EpisodeStatusTag {
  if (context.removal.active) return { text: 'removendo', tone: 'danger' };
  const pending = context.pending;
  const canceling = pending !== null && pending.action === 'cancel' && pending.phase !== 'error';
  if (canceling) return { text: 'cancelando', tone: 'danger' };

  const inFlight = inFlightTag(row.card);
  // Real transfer evidence (baixando) wins over the start copy.
  if (inFlight?.text.startsWith('baixando')) return inFlight;

  // Starting a download (queuing/waiting) must leave "pronto para baixar" immediately.
  const downloadPending =
    pending !== null && pending.action === 'download' && pending.phase !== 'error';
  if (downloadPending) return { text: INICIANDO_DOWNLOAD_COPY, tone: 'progress' };

  // Spec 58: retrying playback verification shows a neutral in-progress word, never success.
  const verifying =
    pending !== null &&
    pending.action === 'watch' &&
    pending.phase !== 'error' &&
    (row.card.kind === 'unanswered' || (row.card.kind === 'failed' && row.card.hasFile === true));
  if (verifying) return { text: VERIFYING_TAG, tone: 'neutral' };

  return inFlight ?? settledTag(row, row.card);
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
