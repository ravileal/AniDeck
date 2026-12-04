import { useEffect, useRef } from 'react';
import { getPlayback } from '../../../api/playback';
import { playbackSubtitlePending } from '../../../api/playbackSubtitle';
import type { PlaybackDTO, PlaybackKind } from '../../../api/types';

/**
 * The modal's second reading of a *provisional* subtitle answer.
 *
 * The api cannot know the file's track list until the player has read its header, so an episode
 * still being fetched comes back as `subtitle:{state:"none"}` plus the `subtitle_pending` note. The
 * badge says "procurando legenda" for that — and this hook is what makes the sentence stop being
 * provisional: while the answer stays pending it asks again, so the viewer sees the verdict
 * (`PT-BR` / `tradução ao vivo` / `sem legenda`) without closing and reopening the modal.
 *
 * Two bounds, both deliberate:
 *
 * - the budget belongs to the target, so a new episode starts asking from zero;
 * - a probe that never answers stops after the budget instead of polling forever, and the badge
 *   keeps its honest "still looking" — an answer that never arrived is not a denial.
 *
 * A re-read only refines the subtitle verdict: an answer that is no longer `enabled` is ignored, so
 * a player that went away mid-session cannot replace a mounted surface with a failure, and a failed
 * read leaves the answer already on screen untouched.
 */

/** How long to wait between reads, and how many reads one target may spend (~9 s in total). */
const REREAD_MS = 1500;
const REREAD_LIMIT = 6;

/** The row the modal opened: the same target the player was mounted with, without its title. */
export interface SubtitleRereadTarget {
  kind: PlaybackKind;
  id: number | string;
}

export function useSubtitleReread(
  target: SubtitleRereadTarget | null,
  playback: PlaybackDTO | null,
  onAnswer: (answer: PlaybackDTO) => void,
): void {
  const readsRef = useRef(0);
  /* Scalar dependencies: a parent re-render with a fresh target object must not restart the budget. */
  const kind = target === null ? null : target.kind;
  const id = target === null ? null : target.id;

  useEffect(() => {
    readsRef.current = 0;
  }, [kind, id]);

  useEffect(() => {
    if (kind === null || id === null || playback === null) return;
    if (!playbackSubtitlePending(playback)) return;
    if (readsRef.current >= REREAD_LIMIT) return;

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      readsRef.current += 1;
      void getPlayback(kind, id, { signal: controller.signal }).then(
        (body) => {
          if (!controller.signal.aborted && body.enabled === true) onAnswer(body);
        },
        () => undefined,
      );
    }, REREAD_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [kind, id, playback, onAnswer]);
}
