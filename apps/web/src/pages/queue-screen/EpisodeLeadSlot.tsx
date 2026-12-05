import { useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { IconButton } from '@ravileal/ui';
import type { EpisodeDTO } from '../../api/types';
import { InfoIcon } from '../components/icons';
import { EpisodeFailureModal } from '../components/EpisodeFailureModal';
import { PlaybackButton } from '../components/PlaybackButton';
import type { EpisodeActionsState } from './episodeActions';

/**
 * The cell's **leading slot** (T85): the player when there is something to open, the reason when the
 * row failed, nothing otherwise.
 *
 * The two states are mutually exclusive by construction — a failed row has no playable answer — so
 * they share one slot and one place that decides which one is drawn. The modal lives with the info
 * button that opens it, exactly as the player modal lives with its button.
 *
 * The modal's `Tentar novamente` runs the row's own handler, so the request is the row's and there
 * is no second call to keep in sync. The press closes the dialog at once (the row is preparing
 * again); if the fresh read lands still failed, the dialog returns with **that** reason, never the
 * one it was closed with — the DTO's new identity is what proves the read is new.
 */

export interface EpisodeLeadSlotProps {
  state: EpisodeActionsState;
  /** The retry the row's own control runs (`retry` or `retryPrepare`, chosen by the cell). */
  onRetry?: (episode: EpisodeDTO) => void;
}

/** The trigger: one press opens the reason. `data-failure-info` is what the browser spec measures. */
function FailureInfoButton({ state, onRetry }: EpisodeLeadSlotProps): ReactElement {
  const [open, setOpen] = useState(false);
  /**
   * The episode snapshot the retry was asked from. When a *different* snapshot arrives and it is
   * still a failure, the modal reopens on its reason: an unchanged object would be the same cached
   * read, not the api's new answer.
   */
  const [retriedFrom, setRetriedFrom] = useState<EpisodeDTO | null>(null);
  /**
   * The press already went out for this snapshot. A ref, not state, because the double submit it
   * guards is two clicks in the same frame: state would not have committed between them.
   */
  const sent = useRef(false);

  useEffect(() => {
    if (retriedFrom === null || state.episode === retriedFrom) return;
    sent.current = false;
    setRetriedFrom(null);
    if (state.failure !== null) setOpen(true);
  }, [retriedFrom, state.episode, state.failure]);

  return (
    <>
      <IconButton
        size="sm"
        variant="ghost"
        aria-label={`Por que ${state.code} falhou`}
        title={`Por que ${state.code} falhou`}
        data-failure-info="true"
        disabled={state.locked}
        onClick={(event) => {
          event.stopPropagation();
          setOpen(true);
        }}
      >
        <InfoIcon />
      </IconButton>
      <EpisodeFailureModal
        open={open}
        code={state.code}
        title={state.episode.title ?? undefined}
        reason={state.failure?.reason ?? null}
        onRetry={
          onRetry === undefined
            ? undefined
            : () => {
                if (sent.current) return;
                sent.current = true;
                setOpen(false);
                setRetriedFrom(state.episode);
                onRetry(state.episode);
              }
        }
        onClose={() => setOpen(false)}
      />
    </>
  );
}

export function EpisodeLeadSlot({ state, onRetry }: EpisodeLeadSlotProps): ReactElement | null {
  if (state.failure !== null) return <FailureInfoButton state={state} onRetry={onRetry} />;
  if (state.play === null) return null;
  return (
    <PlaybackButton
      kind="episode"
      id={state.play.id}
      title={state.play.title}
      code={state.play.code}
      preparing={state.play.preparing}
      disabled={state.locked}
      // The player answered for a row without a file (a torrent in flight); once the file is in the
      // library that answer is stale, so the control asks again instead of staying hidden.
      probeKey={state.episode.hasFile ? 'file' : 'inflight'}
    />
  );
}
