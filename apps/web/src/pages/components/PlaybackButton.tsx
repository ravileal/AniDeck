import { useCallback, useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { getPlayback } from '../../api/playback';
import type { PlaybackKind } from '../../api/types';
import { PlayControl } from './PlayControl';
import { PlayerModal } from './PlayerModal';
import type { PlaybackTarget } from './PlayerModal';
import { usePreparingWindow } from './usePreparingWindow';

/**
 * `▶ Assistir` — the row's entry to the player (T36, T85).
 *
 * The button is a feature flag by construction: it asks the api once, for its own row, and draws
 * nothing until that read answers `enabled:true`. Two consequences are on purpose: a stack without a
 * player and an api that is down look the same to the user (a row without the button, because a
 * broken control is worse than an absent one), and the read is per row and per mount, so nothing
 * here goes stale while the tab is open. The modal re-reads on open: the subtitle verdict belongs to
 * the moment of play, not to this payload.
 *
 * ## Preparing (T85)
 *
 * While the api says the download is `preparing` — or between the press and the player's first
 * terminal frame — the control turns its own border and drops its words (`PlayControl`). The window
 * is bounded by `usePreparingWindow`: `PREPARING_MAX_MS` or the player's own `onReady` ends it, so a
 * row never spins because a modal never answered.
 */

export interface PlaybackButtonProps {
  kind: PlaybackKind;
  /** Route id. A `null` id (synthetic episode row) has no playback route, so no button. */
  id: number | string | null;
  /** Row title, shown by the modal until the answer names the episode. */
  title: string;
  /** Short code for the accessible name (`S01E03`, `E01`); the visible label stays `▶ Assistir`. */
  code?: string;
  /** True while the row has another action in flight, so the two never race. */
  disabled?: boolean;
  /** The api says the download is still `preparing`: the border turns from this render on. */
  preparing?: boolean;
}

type Availability = 'unknown' | 'enabled' | 'disabled';

export function PlaybackButton({
  kind,
  id,
  title,
  code,
  disabled = false,
  preparing = false,
}: PlaybackButtonProps): ReactElement | null {
  const [availability, setAvailability] = useState<Availability>('unknown');
  const [target, setTarget] = useState<PlaybackTarget | null>(null);
  const press = usePreparingWindow();

  useEffect(() => {
    if (id === null) {
      setAvailability('disabled');
      return;
    }
    let active = true;
    const controller = new AbortController();
    setAvailability('unknown');
    void getPlayback(kind, id, { signal: controller.signal }).then(
      (body) => {
        if (active) setAvailability(body.enabled === true ? 'enabled' : 'disabled');
      },
      // 503/502/timeout/socket: the feature is simply not offered here, and the row says nothing
      // about a player it could not confirm.
      () => {
        if (active) setAvailability('disabled');
      },
    );
    return () => {
      active = false;
      controller.abort();
    };
  }, [kind, id]);

  const { arm, reset } = press;
  const open = useCallback((): void => {
    if (id === null) return;
    arm();
    setTarget({ kind, id, title });
  }, [arm, id, kind, title]);

  const close = useCallback((): void => {
    reset();
    setTarget(null);
  }, [reset]);

  if (availability !== 'enabled' || id === null) return null;
  return (
    <>
      <PlayControl
        label={code === undefined ? 'Assistir' : `Assistir ${code}`}
        disabled={disabled}
        turning={preparing || press.turning}
        onOpen={open}
      />
      {/* The preparing window ends with the session: closing the modal resets it (T85). */}
      <PlayerModal target={target} onClose={close} />
    </>
  );
}
