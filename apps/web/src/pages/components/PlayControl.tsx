import type { ReactElement } from 'react';
import { Button } from '@ravileal/ui';
import { PlayIcon } from './playGlyph';
import './episodeActions.css';

/**
 * The play control's two faces (T85).
 *
 * - **Ready**: `▶ Assistir`, the words the row has always printed.
 * - **Preparing**: the glyph alone inside a border that turns. No `Assistir`, no `Preparando…` — the
 *   turning border is the whole message, and the accessible name still says what the press opens.
 *
 * The glyph is an SVG on purpose: a text arrow would be a text node, and the preparing face must
 * carry none.
 */

export interface PlayControlProps {
  /** The accessible name (`Assistir S01E03`), never a visible legend. */
  label: string;
  disabled: boolean;
  /** The border turns: the player has not answered for this row yet. */
  turning: boolean;
  onOpen: () => void;
}

export function PlayControl({ label, disabled, turning, onOpen }: PlayControlProps): ReactElement {
  const hint = turning ? `Abrindo ${label}` : 'Abrir no player';
  const button = (
    <Button
      size="sm"
      variant="secondary"
      disabled={disabled}
      aria-label={label}
      title={hint}
      onClick={onOpen}
    >
      {turning ? <PlayIcon /> : '▶ Assistir'}
    </Button>
  );
  if (!turning) return button;
  return (
    <span
      className="episode-preparing"
      data-play-preparing="true"
      role="status"
      aria-label={`Preparando o player para ${label}`}
    >
      {button}
    </span>
  );
}
