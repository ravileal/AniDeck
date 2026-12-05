import { useState } from 'react';
import type { ReactElement } from 'react';
import { IconButton } from '@ravileal/ui';
import { InfoIcon } from '../components/icons';
import { EpisodeFailureModal } from '../components/EpisodeFailureModal';
import { PlaybackButton } from '../components/PlaybackButton';
import type { EpisodeActionsState } from './episodeActions';

/**
 * The cell's **leading slot** (T85): the player when there is something to open, the reason when the
 * row failed, nothing otherwise.
 *
 * The two states are mutually exclusive by construction — a failed row has no playable answer — so
 * they share one slot and one place that decides which one is drawn. The dialog lives with the info
 * button that opens it, exactly as the player modal lives with its button.
 *
 * The dialog **only explains** (card order §3): the api's reason and a way out. The attempt that can
 * change the outcome is the row's own `Tentar novamente`, outside this slot, so there is no second
 * handler here and nothing to keep in sync.
 */

export interface EpisodeLeadSlotProps {
  state: EpisodeActionsState;
}

/** The trigger: one press opens the reason. `data-failure-info` is what the browser spec measures. */
function FailureInfoButton({ state }: EpisodeLeadSlotProps): ReactElement {
  const [open, setOpen] = useState(false);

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
        onClose={() => setOpen(false)}
      />
    </>
  );
}

export function EpisodeLeadSlot({ state }: EpisodeLeadSlotProps): ReactElement | null {
  if (state.failure !== null) return <FailureInfoButton state={state} />;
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
