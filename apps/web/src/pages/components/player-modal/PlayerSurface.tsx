import type { ReactElement, RefObject } from 'react';
import { Alert, Spinner } from '@ravileal/ui';

/**
 * The box the player is mounted in, in each of its five states (T36, T38).
 *
 * The surface keeps the modal from resizing when the answer lands: the 16:9 black box belongs to the
 * modal's own chrome, and the library's `position: fixed` root is re-anchored to it by
 * `playerModal.css` — the library's stylesheet is not edited. Each refusal is a sentence, never a
 * broken surface: the api's error, a mount that threw, or an answer with no file behind it.
 */

/** The rounded black box the player is mounted in; `position: relative` anchors the override. */
const surfaceStyle = {
  position: 'relative',
  width: '100%',
  aspectRatio: '16 / 9',
  background: '#000',
  borderRadius: 8,
  overflow: 'hidden',
} as const;

const hostStyle = { position: 'absolute', inset: 0 } as const;

/** The five states of the box: waiting, three refusals, and the player itself. */
export function PlayerSurface({
  loading,
  error,
  mountError,
  ready,
  title,
  hostRef,
}: {
  loading: boolean;
  error: string | null;
  mountError: string | null;
  ready: boolean;
  title: string;
  hostRef: RefObject<HTMLDivElement>;
}): ReactElement {
  if (loading) {
    return (
      <div style={surfaceStyle}>
        {/* The kit's spinner is itself `role="status"`, so it owns the accessible name; the surface
            around it keeps the modal from resizing when the answer lands (T36). */}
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
    );
  }
  if (error !== null) {
    return (
      <Alert tone="danger" title="Não foi possível abrir o player">
        {error}
      </Alert>
    );
  }
  if (mountError !== null) {
    return (
      <Alert tone="danger" title="Não foi possível abrir o player">
        {mountError}
      </Alert>
    );
  }
  if (!ready) {
    return (
      <Alert tone="warning" title="Nada para reproduzir">
        O player não informou o arquivo deste episódio. Tente novamente quando o download começar.
      </Alert>
    );
  }
  return (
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
  );
}
