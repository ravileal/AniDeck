import type { EpisodeRemovalBlocker } from '../../api/series';

/**
 * What the screen says when a removal did not finish (T54/T64/T67).
 *
 * The api answers with a reason, never with prose; the sentence for each one lives here so the
 * delete flow has one table to read instead of a ternary chain, and so the exact words are covered
 * by a unit test instead of only by a toast assertion.
 */
const REMOVAL_BLOCKER_MESSAGES: Record<EpisodeRemovalBlocker, string> = {
  file_still_there: 'O servidor ainda reporta o arquivo deste episódio; nada foi alterado na tela.',
  progress_still_there: 'O progresso deste episódio ainda está gravado no servidor.',
  player_still_plays: 'O player ainda consegue abrir este episódio.',
  unanswered: 'O servidor não respondeu para confirmar a remoção.',
};

/** The reason the api refused to confirm the removal, in the screen's words. */
export const removalBlockerMessage = (reason: EpisodeRemovalBlocker): string =>
  REMOVAL_BLOCKER_MESSAGES[reason] ?? REMOVAL_BLOCKER_MESSAGES.unanswered;

/**
 * The settlement only has two honest outcomes: the file is still reported (a removal that did not
 * happen, the one case that is final) or the read never landed. Anything else is the generic
 * silence, because a sentence about a cause the api did not name would be invented.
 */
export const settlementBlockerMessage = (reason: EpisodeRemovalBlocker | null): string =>
  reason === 'file_still_there'
    ? REMOVAL_BLOCKER_MESSAGES.file_still_there
    : REMOVAL_BLOCKER_MESSAGES.unanswered;

/** The toast shape the kit takes; spelled out so these builders stay free of the kit's types. */
export interface RemovalNotice {
  title: string;
  description: string;
  tone: 'danger';
}

/** The api refused to confirm the removal: the row stays and the sentence names the reason. */
export const removalFailedNotice = (reason: EpisodeRemovalBlocker): RemovalNotice => ({
  title: 'A remoção não terminou',
  description: removalBlockerMessage(reason),
  tone: 'danger',
});

/** The removal was confirmed but the season read never turned the episode actionable (T67). */
export const removalUnsettledNotice = (reason: EpisodeRemovalBlocker | null): RemovalNotice => ({
  title: 'A remoção não terminou',
  description: settlementBlockerMessage(reason),
  tone: 'danger',
});
