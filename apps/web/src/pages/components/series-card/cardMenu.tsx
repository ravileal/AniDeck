import { useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { IconButton } from '@ravileal/ui';
import type { SeriesDTO } from '../../../api/types';
import { coverChipStyle } from './coverChip';
import { CardMenuPanel } from './cardMenuPanel';

/**
 * The card's explicit action menu (T44, extended by T49).
 *
 * This is the fix for the measured complaint: removal used to live *behind the monitor marker*, a
 * control whose label ("Monitorar …") announced the opposite of what its dialog also did. The marker
 * stays the monitor switch; the destructive verb moves into its own menu, whose accessible name
 * says whose actions it holds.
 *
 * A menu and not a bare button because the card will keep gaining verbs (T44 added the removal, T49
 * the episode list: "Baixar" / "Baixar e assistir" for one episode of this series). The kit ships a
 * `Menu`, but its trigger is a bordered text pill with a caret — too wide for the corner and for the
 * row's action slot — so the trigger here is the same `IconButton` the marker uses and the list is
 * the minimum a menu needs: `role="menu"`, `role="menuitem"`, Escape and a click outside to close.
 * The list closes before it hands the series to the page, so no dialog ever opens under an open menu.
 *
 * The list itself is `cardMenuPanel`, beside this file: this module owns the behaviour (trigger,
 * outside click, Escape, focus) and that one owns the two rows it offers.
 */

/**
 * The action menu's glyph: three dots, the shape every gallery uses for "the card's other verbs".
 * The stroke matches `../icons`; the glyph lives here because this menu is its only user.
 */
function MoreIcon(): ReactElement {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="5" cy="12" r="1.9" />
      <circle cx="12" cy="12" r="1.9" />
      <circle cx="19" cy="12" r="1.9" />
    </svg>
  );
}

export interface CardActionMenuProps {
  series: SeriesDTO;
  onRemove: (series: SeriesDTO) => void;
  /** Opens the card's episode menu (T49): the series' episodes, each with its two download verbs. */
  onEpisodes: (series: SeriesDTO) => void;
  variant: 'glass' | 'ghost';
}

/** The trigger and its two verbs. */
export function CardActionMenu({
  series,
  onRemove,
  onEpisodes,
  variant,
}: CardActionMenuProps): ReactElement {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const firstItem = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    // The menu opens under the trigger's own focus, so a keyboard user is already one Enter from
    // the verb; a pointer user keeps the click where they aimed it.
    firstItem.current?.focus();
    const onPointerDown = (event: MouseEvent): void => {
      if (root.current !== null && root.current.contains(event.target as Node)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const label = `Ações de ${series.titleRomaji}`;

  return (
    <span ref={root} style={{ position: 'relative', display: 'inline-flex' }}>
      <IconButton
        ref={trigger}
        variant={variant}
        size="sm"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title="Mais ações"
        // On the cover the trigger wears the same chip as the marker beside it; in the row it sits
        // on the card's own surface and keeps the ghost shape.
        style={variant === 'glass' ? coverChipStyle('var(--ui-text)') : undefined}
        onClick={() => setOpen((current) => !current)}
      >
        <MoreIcon />
      </IconButton>

      {open ? (
        <CardMenuPanel
          label={label}
          firstItemRef={firstItem}
          onEpisodes={() => {
            setOpen(false);
            onEpisodes(series);
          }}
          onRemove={() => {
            setOpen(false);
            onRemove(series);
          }}
        />
      ) : null}
    </span>
  );
}
