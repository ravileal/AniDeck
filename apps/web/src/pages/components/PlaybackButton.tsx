import { useCallback, useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { Button } from '@ravileal/ui';
import { getPlayback } from '../../api/playback';
import type { PlaybackKind } from '../../api/types';
import { PlayerModal } from './PlayerModal';
import type { PlaybackTarget } from './PlayerModal';
import './episodeActions.css';

/**
 * `▶ Assistir` — the row's entry to the player (task T36).
 *
 * The button is a feature flag by construction: it asks the api once, for its own row, and draws
 * nothing until that read answers `enabled:true`. Three consequences, all on purpose:
 *
 * - a stack without a player (`503 player_disabled`) and an api that is down look the same to the
 *   user — a row without the button — because a broken control is worse than an absent one. The
 *   rule of this screen is that the queue never degrades because one optional feature is off;
 * - the read is per row and per mount: there is no shared cache to go stale when the player is
 *   enabled while the tab is open, and no request for a row that is not rendered;
 * - the modal re-reads on open. This payload only decides *whether* to offer the button; the
 *   subtitle verdict is the api's at the moment of play, and the modal is where that is honoured.
 *
 * T64: while the episode is downloading, the same button carries its own progress — the border of
 * the control is filled to `progressPercent` (`--playback-progress`), so "assistir enquanto baixa"
 * is one control that says how much is already there. The number comes from the queue stream the
 * screen already reads; nothing here polls.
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
  /**
   * Download share of this episode, `0`–`100`, when the queue says it is in flight. `null` is "not
   * known", and it keeps the plain button — a border filled to a guessed number is worse than none.
   */
  progressPercent?: number | null;
}

type Availability = 'unknown' | 'enabled' | 'disabled';

export function PlaybackButton({
  kind,
  id,
  title,
  code,
  disabled = false,
  progressPercent = null,
}: PlaybackButtonProps): ReactElement | null {
  const [availability, setAvailability] = useState<Availability>('unknown');
  const [target, setTarget] = useState<PlaybackTarget | null>(null);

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
      () => {
        // 503/502/timeout/socket: the feature is simply not offered here. The page is intact and
        // the row says nothing about a player it could not confirm.
        if (active) setAvailability('disabled');
      },
    );

    return () => {
      active = false;
      controller.abort();
    };
  }, [kind, id]);

  const open = useCallback((): void => {
    if (id === null) return;
    setTarget({ kind, id, title });
  }, [id, kind, title]);

  const close = useCallback((): void => setTarget(null), []);

  if (availability !== 'enabled' || id === null) return null;

  // Clamped and whole: a bar or a ring at 102 % is a bug on screen, not a number.
  const progress =
    progressPercent === null || !Number.isFinite(progressPercent)
      ? null
      : Math.max(0, Math.min(100, Math.round(progressPercent)));
  const label = code === undefined ? 'Assistir' : `Assistir ${code}`;

  const button = (
    <Button
      size="sm"
      variant="secondary"
      disabled={disabled}
      aria-label={label}
      title={progress === null ? 'Abrir no player' : `Abrir no player · ${progress}% baixado`}
      onClick={open}
    >
      ▶ Assistir
    </Button>
  );

  return (
    <>
      {progress === null ? (
        button
      ) : (
        <span
          className="playback-progress"
          data-playback-progress={String(progress)}
          style={{ ['--playback-progress' as string]: String(progress) }}
        >
          {button}
        </span>
      )}
      <PlayerModal target={target} onClose={close} />
    </>
  );
}
