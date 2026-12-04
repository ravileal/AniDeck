import type { PlaybackDTO, PlaybackSubtitleBadge, PlaybackSubtitleState } from './types';

/**
 * The subtitle badge: a *reading* of the playback answer, in the three things the screens paint.
 *
 * `ptbr` (green) is a track the file carries or a translation already stored, `tradução ao vivo`
 * (amber) is the player translating as it plays, and `sem legenda` (grey) is the *absence verdict*:
 * the api probed the file and there is no track to serve. Absence is the one label a viewer acts on
 * — they stop looking for subtitles — so it may only be worn when the answer is final.
 *
 * The defect this module exists for: the badge used to default every unknown answer to
 * `sem legenda`, and the api answers `subtitle:{state:"none"}` with the `subtitle_pending` note
 * while the player is still reading the file's track list. The modal therefore told the viewer the
 * episode had no subtitle, and corrected itself a moment later; the first sentence is the one that
 * gets read.
 */

/**
 * The notes the api leaves in `reason` when it could not *probe* the file yet. The player answers
 * `503 subtitle not ready` while the first pieces of a torrent are still on their way; the api has
 * no state for "not known yet", so it says `none` (its only word for "nothing served") and names
 * the reason here.
 */
const PENDING_SUBTITLE_NOTES = new Set(['subtitle_pending']);

/**
 * Is this answer still a *provisional* absence? True with no answer yet (the read is in flight: an
 * unanswered episode is not a subtitle-less one) and for a `none` the api marked as pending.
 * Everything else is a verdict.
 */
export const playbackSubtitlePending = (playback: PlaybackDTO | null): boolean => {
  if (playback === null) return true;
  if (playback.subtitle?.state !== 'none') return false;
  const notes = (playback.reason ?? '').split(',').map((note) => note.trim());
  return notes.some((note) => PENDING_SUBTITLE_NOTES.has(note));
};

/** The badge the modal wears: a provisional answer says it is looking, never that there is none. */
export const playbackSubtitleBadge = (playback: PlaybackDTO | null): PlaybackSubtitleBadge => {
  if (playbackSubtitlePending(playback)) {
    return { label: 'procurando legenda', tone: 'neutral' };
  }
  const state: PlaybackSubtitleState | null = playback?.subtitle?.state ?? null;
  switch (state) {
    case 'ptbr':
      return { label: 'PT-BR', tone: 'success' };
    case 'live':
      return { label: 'tradução ao vivo', tone: 'warning' };
    default:
      return { label: 'sem legenda', tone: 'neutral' };
  }
};
