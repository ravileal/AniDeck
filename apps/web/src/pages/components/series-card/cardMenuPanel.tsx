import type { ReactElement, RefObject } from 'react';
import { DownloadIcon, TrashIcon } from '../icons';

/**
 * The action menu's list (T44): the panel the trigger opens, and the one row shape both verbs wear.
 *
 * It lives beside `cardMenu` rather than inside it because the panel is a layout, not a behaviour:
 * the trigger, the outside click and the Escape key stay in the menu, while the list only knows the
 * two labels it offers and the handler of each. Every handler already closed the menu before it was
 * passed in, so no dialog can open under a menu that is still on screen.
 */

/** One row of the menu: the same box both verbs wear, only the colour and the border differ. */
function MenuItem({
  label,
  danger,
  topBorder,
  onPress,
  itemRef,
  icon,
}: {
  label: string;
  danger: boolean;
  topBorder: boolean;
  onPress: () => void;
  itemRef?: RefObject<HTMLButtonElement>;
  icon: ReactElement;
}): ReactElement {
  return (
    <button
      ref={itemRef}
      type="button"
      role="menuitem"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        width: '100%',
        padding: '8px 10px',
        border: 'none',
        ...(topBorder ? { borderTop: '1px solid var(--ui-border)' } : {}),
        borderRadius: 7,
        background: 'none',
        color: danger ? 'var(--ui-red)' : 'var(--ui-text)',
        font: 'inherit',
        fontSize: 13,
        textAlign: 'left',
        cursor: 'pointer',
      }}
      onClick={onPress}
    >
      {icon}
      {label}
    </button>
  );
}

export interface CardMenuPanelProps {
  /** Accessible name of the list; the trigger wears the same one. */
  label: string;
  /** The first row, so the menu opens with focus already on a verb. */
  firstItemRef: RefObject<HTMLButtonElement>;
  onEpisodes: () => void;
  onRemove: () => void;
}

export function CardMenuPanel({
  label,
  firstItemRef,
  onEpisodes,
  onRemove,
}: CardMenuPanelProps): ReactElement {
  return (
    <div
      role="menu"
      aria-label={label}
      style={{
        position: 'absolute',
        top: 'calc(100% + 6px)',
        right: 0,
        zIndex: 30,
        display: 'flex',
        flexDirection: 'column',
        minWidth: 210,
        padding: 4,
        background: 'var(--ui-surface)',
        border: '1px solid var(--ui-border)',
        borderRadius: 10,
        boxShadow: 'var(--ui-shadow)',
      }}
    >
      <MenuItem
        itemRef={firstItemRef}
        label="Episódios"
        danger={false}
        topBorder={false}
        icon={<DownloadIcon />}
        onPress={onEpisodes}
      />
      <MenuItem
        label="Remover da biblioteca"
        danger
        topBorder
        icon={<TrashIcon />}
        onPress={onRemove}
      />
    </div>
  );
}
