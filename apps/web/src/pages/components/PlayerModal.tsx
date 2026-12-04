import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactElement } from 'react';
import { Button, Modal } from '@ravileal/ui';
import { toApiError } from '../../api/client';
import {
  PLAYER_DISABLED_MESSAGE,
  getPlayback,
  playbackErrorMessage,
  playbackModeLabel,
} from '../../api/playback';
import { playbackSubtitleBadge } from '../../api/playbackSubtitle';
import type { PlaybackDTO, PlaybackKind } from '../../api/types';
import { playbackTarget, playerBase, playerCredential } from '../../player/playbackTarget';
import { mountPlayer } from '../../player/playerMount';
import type { PlayerHandle, PlayerReport } from '../../player/playerMount';
import { reportProgress } from '../../player/progressReport';
import { usePlayerKeys } from '../../player/usePlayerKeys';
import { PlaybackHeader } from './player-modal/PlaybackHeader';
import { PlayerSurface } from './player-modal/PlayerSurface';
import { useModalPlayerLoad } from './player-modal/useModalPlayerLoad';
import { useSubtitleReread } from './player-modal/useSubtitleReread';
import './playerModal.css';

/**
 * The player modal (task T36, re-based on the player *library* in T38).
 *
 * It used to be a 16:9 `<iframe>` on the player's own origin. The player now publishes its UI as a
 * package, so the modal mounts the same library the TV route mounts — one player, two hosts — and
 * the iframe (with its missing close button, its own scrollbar and its "refused to connect" on a
 * loopback address) is gone.
 *
 * Three rules from T36 survive, because they are about the answer, not about the frame:
 *
 * 1. the read happens on open, not on mount — the subtitle verdict belongs to the moment of play;
 * 2. every failure is a sentence, never a broken surface: a 503 `player_disabled` says the player is
 *    not configured on this stack, any other error keeps the api's own message;
 * 3. nothing here writes the library — closing leaves the page exactly as it was. The one write is
 *    the progress report the player asks for (`onReport`), through the route the player itself used.
 *
 * The library paints `position: fixed`, which belongs to the TV route (a whole screen). Inside the
 * modal that would cover the modal's own chrome, so `playerModal.css` re-anchors `.lp-root .pl` to
 * this surface with one scoped rule — the library's stylesheet is not edited.
 */

export interface PlaybackTarget {
  kind: PlaybackKind;
  /** Row id (episode) or queue uuid, as the route takes it. */
  id: number | string;
  /** The row's own title, shown until the answer carries a better one. */
  title: string;
}

export interface PlayerModalProps {
  /** `null` keeps the modal closed; the object opens it on that episode/queue item. */
  target: PlaybackTarget | null;
  onClose: () => void;
}

const footerStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'flex-end',
  gap: 8,
};

/** The sentence the modal shows when the read failed. */
const messageFor = (reason: unknown): string => playbackErrorMessage(toApiError(reason));

/** A stable key for the mounted target: a new object per render must not remount the player. */
const targetKeyOf = (playback: PlaybackDTO | null): string | null => {
  const target = playbackTarget(playback);
  if (target === null) return null;
  return target.kind === 'torrent'
    ? `torrent:${target.hash}:${target.index}`
    : `local:${target.ref}`;
};

export function PlayerModal({ target, onClose }: PlayerModalProps): ReactElement {
  const [playback, setPlayback] = useState<PlaybackDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mountError, setMountError] = useState<string | null>(null);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<PlayerHandle | null>(null);

  /** `onClose` is called from inside the player (X / Esc) and from the footer: always the latest. */
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (target === null) {
      setPlayback(null);
      setError(null);
      setLoading(false);
      return;
    }

    let active = true;
    const controller = new AbortController();
    setPlayback(null);
    setError(null);
    setMountError(null);
    setLoading(true);

    void getPlayback(target.kind, target.id, { signal: controller.signal }).then(
      (body) => {
        if (!active) return;
        setPlayback(body);
        setLoading(false);
        // `enabled:false` is the same verdict as the 503, for the routes that can answer a body;
        // an answer that is not `true` (or a body we cannot read) reads as "no player here".
        setError(body.enabled === true ? null : (body.reason ?? PLAYER_DISABLED_MESSAGE));
      },
      (reason: unknown) => {
        if (!active || controller.signal.aborted) return;
        setError(messageFor(reason));
        setLoading(false);
      },
    );

    return () => {
      active = false;
      controller.abort();
    };
  }, [target]);

  /** The badge may not claim an absence the api has not confirmed: a pending answer asks again. */
  useSubtitleReread(target, playback, setPlayback);

  const modeLabel = playbackModeLabel(playback);
  const baseUrl = error === null ? playerBase(playback) : null;
  const targetKey = error === null ? targetKeyOf(playback) : null;
  const token = playerCredential(playback);
  /**
   * The player's own load state (`playerLoad.ts`): an unreachable origin or a file that never
   * starts is a sentence with a retry, not a spinner the viewer has to kill the tab to escape.
   */
  const load = useModalPlayerLoad({
    hostRef,
    playback,
    baseUrl,
    targetKey,
    active: target !== null && error === null && targetKey !== null,
    mountError,
    clearMountError: () => setMountError(null),
  });
  const title = playback?.title ?? target?.title ?? 'Player';
  /** The episode this modal reports progress for; a queue row has no episode id of its own. */
  const episodeId =
    target !== null && target.kind === 'episode' && typeof target.id === 'number'
      ? target.id
      : null;

  /** The player's report, written to the same progress route the TV's route uses. */
  const handleReport = useCallback(
    (payload: PlayerReport): void => {
      if (episodeId === null) return;
      void reportProgress({ episodeId, token, origin: window.location.origin }, payload);
    },
    [episodeId, token],
  );

  /**
   * One mount per (base, target, credential). Anything else in the options is read through a ref,
   * so a parent re-render cannot tear down a running player.
   */
  useEffect(() => {
    const host = hostRef.current;
    if (host === null || baseUrl === null || targetKey === null) return;
    if (load.phase !== 'ready') return;
    const answer = playback;
    if (answer === null) return;

    const playable = playbackTarget(answer);
    if (playable === null) return;

    setMountError(null);
    let handle: PlayerHandle;
    try {
      handle = mountPlayer(host, {
        baseUrl,
        token,
        target: playable,
        autoplay: true,
        // No subtitle option: the library derives the track from the file (a pt-BR track is played
        // as is, a file without one gets the automatic rendition while it downloads) and confirms
        // the choice itself. The api's verdict only feeds the badge above.
        title: answer.title,
        onClose: () => closeRef.current(),
        onReport: handleReport,
      });
    } catch {
      setMountError('O player não conseguiu abrir este arquivo.');
      return;
    }

    handleRef.current = handle;
    return () => {
      handleRef.current = null;
      handle.destroy();
    };
    // `playback` is captured on purpose: it is the answer this mount was built from, and the key
    // below is what says "a different file".
  }, [baseUrl, handleReport, load.phase, targetKey, token]);

  usePlayerKeys({ handleRef });

  /** A failed load is retried from the surface's own button; the playback read is not repeated. */
  return (
    <Modal
      open={target !== null}
      title={title}
      onClose={onClose}
      closeLabel="Fechar player"
      maxWidth={960}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <PlaybackHeader
          badge={playbackSubtitleBadge(playback)}
          modeLabel={modeLabel}
          failed={error !== null}
        />

        <PlayerSurface
          loading={loading || load.probing}
          error={error}
          mountError={load.surfaceError}
          ready={baseUrl !== null && targetKey !== null && load.phase !== 'failed'}
          title={title}
          hostRef={hostRef}
        />

        <div style={footerStyle}>
          {load.surfaceError === null ? null : (
            <Button variant="secondary" size="sm" onClick={load.retry}>
              Tentar de novo
            </Button>
          )}
          <Button variant="secondary" size="sm" onClick={onClose}>
            Fechar
          </Button>
        </div>
      </div>
    </Modal>
  );
}
