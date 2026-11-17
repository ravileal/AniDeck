import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactElement } from 'react';
import { Alert, Badge, Button, Modal, Spinner } from '@ravileal/ui';
import { toApiError } from '../../api/client';
import {
  PLAYER_DISABLED_MESSAGE,
  getPlayback,
  playbackErrorMessage,
  playbackModeLabel,
  playbackSubtitleBadge,
} from '../../api/playback';
import type { PlaybackDTO, PlaybackKind } from '../../api/types';
import { playbackTarget, playerBase, playerCredential } from '../../player/playbackTarget';
import { mountPlayer } from '../../player/playerMount';
import type { PlayerHandle, PlayerReport } from '../../player/playerMount';
import { reportProgress } from '../../player/progressReport';
import { usePlayerKeys } from '../../player/usePlayerKeys';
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

/** The rounded black box the player is mounted in; `position: relative` anchors the override. */
const surfaceStyle: CSSProperties = {
  position: 'relative',
  width: '100%',
  aspectRatio: '16 / 9',
  background: '#000',
  borderRadius: 8,
  overflow: 'hidden',
};

const hostStyle: CSSProperties = {
  position: 'absolute',
  inset: 0,
};

const headerRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 8,
};

const footerStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'flex-end',
  gap: 8,
};

/** Turns any rejection into the sentence the modal shows. */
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

  const badge = playbackSubtitleBadge(playback);
  const modeLabel = playbackModeLabel(playback);
  const baseUrl = error === null ? playerBase(playback) : null;
  const targetKey = error === null ? targetKeyOf(playback) : null;
  const token = playerCredential(playback);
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
  }, [baseUrl, targetKey, token, handleReport]);

  usePlayerKeys(handleRef);

  const ready = baseUrl !== null && targetKey !== null;

  return (
    <Modal
      open={target !== null}
      title={title}
      onClose={onClose}
      closeLabel="Fechar player"
      maxWidth={960}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={headerRowStyle}>
          <Badge tone={badge.tone} variant="soft" dot>
            {badge.label}
          </Badge>
          {modeLabel !== null ? (
            <span style={{ color: 'var(--ui-text-3)', fontSize: 12 }}>{modeLabel}</span>
          ) : null}
        </div>

        {loading ? (
          <div style={surfaceStyle}>
            {/* The kit's spinner is itself `role="status"`, so it owns the accessible name; the
                surface around it keeps the modal from resizing when the answer lands (T36). */}
            <div
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Spinner size={24} label="Carregando player" />
            </div>
          </div>
        ) : error !== null ? (
          <Alert tone="danger" title="Não foi possível abrir o player">
            {error}
          </Alert>
        ) : mountError !== null ? (
          <Alert tone="danger" title="Não foi possível abrir o player">
            {mountError}
          </Alert>
        ) : !ready ? (
          <Alert tone="warning" title="Nada para reproduzir">
            O player não informou o arquivo deste episódio. Tente novamente quando o download
            começar.
          </Alert>
        ) : (
          <div style={surfaceStyle} className="player-modal-surface" data-player-surface>
            {/* The library paints its own `.lp-root` subtree here; the host owns the box. */}
            <div
              style={hostStyle}
              ref={hostRef}
              data-player-host
              aria-label={`Player — ${title}`}
              role="group"
            />
          </div>
        )}

        <div style={footerStyle}>
          <Button variant="secondary" size="sm" onClick={onClose}>
            Fechar
          </Button>
        </div>
      </div>
    </Modal>
  );
}
