import type { EpisodeStatusTag } from '../../statusTag';
import { STATE_ACTION_CONFIG } from '../media-item/double-button/stateActionConfig';
import type { EpisodeActionState } from './state';

/**
 * The status word and the orb token of a flattened state, in the vocabulary `statusTag.ts` and
 * the orb already print. The table carries the base word per state; where the printed word
 * depends on data the table cannot see (a sample percent, `monitored`, a watch-pending origin),
 * it is derived here.
 */

/**
 * The downloading badge: the proven share when there is evidence, `processando` when there is not.
 * Evidence is the client's sample alone (`statusTag.ts`): the `moving` kind or a known sample
 * share — never the queue percent, which the flattened state keeps for the ring.
 */
function downloadingTag(state: EpisodeActionState): EpisodeStatusTag {
  const percent = state.transferPercent === undefined ? state.percent : state.transferPercent;
  const hasEvidence = state.transferKind === 'moving' || (percent !== null && percent > 0);
  if (!hasEvidence) return { text: 'processando', tone: 'progress' };
  return {
    text: percent === null ? 'baixando' : `baixando ${percent}%`,
    tone: 'progress',
  };
}

function soonTag(state: EpisodeActionState): EpisodeStatusTag {
  return state.monitored
    ? { text: 'aguardando lançamento', tone: 'soon' }
    : { text: 'pronto para agendar', tone: 'soon' };
}

/**
 * A watch started over a download keeps the download's share, but the row is waiting on the
 * player now: the badge says so and carries the same percent the download ring paints.
 */
function watchPendingTag(state: EpisodeActionState): EpisodeStatusTag {
  const percent = state.transferPercent === undefined ? state.percent : state.transferPercent;
  return {
    text: percent === null ? 'carregando player' : `carregando player ${percent}%`,
    tone: 'progress',
  };
}

/** A `watch-pending` row wears its origin's badge; without an origin it carries the table's `null`. */
function inheritedTag(state: EpisodeActionState): EpisodeStatusTag | null {
  switch (state.origin) {
    case 'downloading':
    case 'preparing':
      return watchPendingTag(state);
    case 'downloaded':
    case 'unanswered':
      return { text: 'baixado', tone: 'success' };
    case 'upcoming':
      return soonTag(state);
    case 'failed':
      return { text: 'falhou', tone: 'danger' };
    case 'removing':
      return { text: 'removendo', tone: 'danger' };
    case 'missing':
    case 'unavailable':
      return { text: 'pronto para baixar', tone: 'neutral' };
    default:
      return null;
  }
}

export function tagOf(state: EpisodeActionState): EpisodeStatusTag | null {
  if (state.state === 'upcoming' || state.state === 'monitor-pending') return soonTag(state);
  if (state.state === 'downloading') return downloadingTag(state);
  if (state.state === 'watch-pending') return inheritedTag(state);
  return STATE_ACTION_CONFIG[state.state].tag;
}

export function orbOf(state: EpisodeActionState): string {
  if (state.state === 'watch-pending') {
    switch (state.origin) {
      case 'upcoming':
        return 'soon';
      case 'failed':
        return 'retry';
      case 'preparing':
      case 'downloading':
        return 'download';
      case 'downloaded':
      case 'unanswered':
        return 'play';
      default:
        break;
    }
  }
  return STATE_ACTION_CONFIG[state.state].orb;
}
