import type { MutableRefObject, ReactElement } from 'react';
import { LaunchIcon, LibraryIcon } from '../TvRailIcons';

/**
 * What the rail paints: the destinations, the fallback mark and the item list itself.
 *
 * The rail is **navigation only** (T62 §2). The two content rows the shelf paints — «Continuar
 * assistindo» and «Lançando recentemente» — are the library's, and they live there and nowhere
 * else: a sidebar is a way around the app, not a second, narrower copy of the screen it sits next
 * to. What is left is the library itself (a scroll target on `/tv`) and the cour (its own route).
 *
 * There is deliberately no «Fila» or «Regras» item: the TV shell has no such screen yet, and a
 * destination that drops a viewer into the mouse layout is worse than a shorter rail.
 */

/** How many rail items one page paints; the rest are paged, never scrolled. */
export const TV_SIDEBAR_MAX_ITEMS = 6;

/** One destination of the TV rail. */
export interface TvRailItem {
  /** Stable id; for a section item it is also the anchor id the shelf paints. */
  id: string;
  label: string;
  /** The glyph painted in both states. A custom list without icons keeps a neutral mark. */
  icon?: ReactElement;
  /** A section of `/tv` the item scrolls to. */
  section?: string;
  /** A `/tv/**` route the item opens. Ignored when `section` is present. */
  path?: string;
}

export const DEFAULT_TV_RAIL_ITEMS: readonly TvRailItem[] = Object.freeze([
  { id: 'library', label: 'Biblioteca', icon: <LibraryIcon />, section: 'library' },
  { id: 'season', label: 'Lançamentos', icon: <LaunchIcon />, path: '/tv/season' },
]);

/** A neutral fallback mark, so a custom item list never paints an empty 24px slot. */
const FALLBACK_ICON = (
  <svg width={24} height={24} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <circle cx="12" cy="12" r="4" fill="currentColor" />
  </svg>
);

export interface RailItemListProps {
  /** The items painted on this page. */
  visible: readonly TvRailItem[];
  /** The item whose route the location names, if any. */
  activeId: string | undefined;
  itemRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  /** The item the ring was last on, by id: a page change must not lose the way back (T66 §1). */
  lastItemId: MutableRefObject<string | null>;
  onActivate: (item: TvRailItem) => void;
}

/** The painted items: one button each, carrying its glyph and its clipped word. */
export function RailItemList({
  visible,
  activeId,
  itemRefs,
  lastItemId,
  onActivate,
}: RailItemListProps): ReactElement {
  return (
    <ol className="tv-sidebar-list">
      {visible.map((item, index) => (
        <li className="tv-sidebar-item" key={item.id}>
          <button
            type="button"
            className="tv-sidebar-link"
            ref={(element) => {
              itemRefs.current[index] = element;
            }}
            data-section-id={item.id}
            data-active={activeId === item.id ? 'true' : 'false'}
            title={item.label}
            onFocus={() => {
              lastItemId.current = item.id;
            }}
            onClick={() => onActivate(item)}
          >
            <span className="tv-sidebar-icon" aria-hidden="true">
              {item.icon ?? FALLBACK_ICON}
            </span>
            <span className="tv-sidebar-label">{item.label}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}
