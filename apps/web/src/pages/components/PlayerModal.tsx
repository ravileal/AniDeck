import { useEffect, useState } from 'react';
import type { CSSProperties, ReactElement } from 'react';
import { Alert, Badge, Button, Modal, Spinner } from '@ravileal/ui';
import { toApiError } from '../../api/client';
import {
  PLAYER_DISABLED_MESSAGE,
  getPlayback,
  playbackErrorMessage,
  playbackModeLabel,
  playbackSubtitleBadge,
  playerSrc,
} from '../../api/playback';
import type { PlaybackDTO, PlaybackKind } from '../../api/types';

/**
 * The player modal (task T36).
 *
 * It is the only place the app embeds another origin: a 16:9 `<iframe>` on the stack's player
 * (`liveplay`), pointed at the torrent the api named. Three rules shape it:
 *
 * 1. the read happens on open, not on mount — the subtitle verdict belongs to the moment of play
 *    (the api decides `ptbr` / `live` / `none` per request), so a payload captured when the row
 *    painted would be a stale promise;
 * 2. every failure is a sentence, never a broken frame: a 503 `player_disabled` says the player is
 *    not configured on this stack, any other error keeps the api's own message;
 * 3. nothing here writes — the iframe is the entire integration, and closing it leaves the page
 *    exactly as it was.
 *
 * `referrerpolicy="no-referrer"` keeps the tracker's URL out of the player's logs, and
 * `allow="autoplay; fullscreen"` is what the player needs for its own start button.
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

const frameStyle: CSSProperties = {
  position: 'relative',
  width: '100%',
  aspectRatio: '16 / 9',
  background: '#000',
  borderRadius: 8,
  overflow: 'hidden',
};

const iframeStyle: CSSProperties = {
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  border: 0,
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

export function PlayerModal({ target, onClose }: PlayerModalProps): ReactElement {
  const [playback, setPlayback] = useState<PlaybackDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
  const src = error === null ? playerSrc(playback) : null;
  const title = playback?.title ?? target?.title ?? 'Player';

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
          <div style={frameStyle}>
            {/* The kit's spinner is itself `role="status"`, so it owns the accessible name; the
                frame around it keeps the modal from resizing when the answer lands (T36). */}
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
        ) : src === null ? (
          <Alert tone="warning" title="Nada para reproduzir">
            O player não informou o arquivo deste episódio. Tente novamente quando o download
            começar.
          </Alert>
        ) : (
          <div style={frameStyle}>
            <iframe
              src={src}
              title={`Player — ${title}`}
              allow="autoplay; fullscreen"
              allowFullScreen
              referrerPolicy="no-referrer"
              style={iframeStyle}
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
