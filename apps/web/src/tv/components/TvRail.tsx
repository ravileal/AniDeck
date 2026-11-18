import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { LaunchIcon, LibraryIcon, RailChevronIcon } from './TvRailIcons';
import { TvRailSearch } from './TvRailSearch';

/**
 * The TV rail (T51 §1) — a real sidebar, not a column of labels.
 *
 * ## Collapsed by default, two widths, no reflow
 *
 * The rail paints 88px of icons and grows to 264px when the viewer actually wants it: the pointer
 * enters it, something inside it takes focus, or the remote presses its dedicated key. The
 * expansion is a **CSS** transition on a box that is positioned over the content
 * (`.tv-sidebar` inside `.tv-rail-slot`), so walking the mouse across the screen never reschedules
 * the grid and never reflows the wall: the content keeps its 88px reservation and the expanded rail
 * slides over it on an opaque background.
 *
 * ## Items
 *
 * Each item carries a glyph and a word. The glyph is what survives the collapse; the word is
 * clipped by the stylesheet (not unmounted), so the button keeps one accessible name in both
 * states and the `title` gives the tooltip a pointer user expects.
 *
 * Two kinds of destination, and the difference is the route:
 * - an item with `section` scrolls the shelf to that section's anchor (`/tv`);
 * - an item with `path` is another `/tv/**` screen (Lançamentos). It navigates, keeping the current
 *   query string, because `?tv=1` is how a laptop preview stays in the 10-foot layout.
 *
 * ## The search, and the remote
 *
 * The expanded rail opens with `TvRailSearch` (T51 §2): the anime field lives here now, not in a bar
 * over the wall. The remote's path through it is one dedicated key — `s` opens the rail and puts the
 * caret in the field — and ↓ on an empty field walks down into the items, which is how a viewer
 * reaches «Lançamentos» without a pointer. Escape empties the field first and closes the rail on the
 * second press, so the key never becomes a dead end.
 *
 * ## No scroller
 *
 * §5 of the T46 spec is still law here: `overflow-y: hidden` in the stylesheet, and more items than
 * `TV_SIDEBAR_MAX_ITEMS` are **paged** by the `+N` control instead of growing a scrollbar a remote
 * cannot operate.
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

/**
 * The rail is **navigation only** (T62 §2). The two content rows the shelf paints — «Continuar
 * assistindo» and «Lançando recentemente» — are the library's, and they live there and nowhere
 * else: a sidebar is a way around the app, not a second, narrower copy of the screen it sits next
 * to. What is left is the library itself (a scroll target on `/tv`) and the cour (its own route).
 *
 * There is deliberately no «Fila» or «Regras» item: the TV shell has no such screen yet, and a
 * destination that drops a viewer into the mouse layout is worse than a shorter rail.
 */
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

export interface TvSidebarProps {
  items?: readonly TvRailItem[];
  /** A section item was picked: the shell scrolls the matching anchor into view. */
  onPick?: (id: string) => void;
}

/**
 * The rail itself.
 *
 * `pinned` is the viewer's own decision (the toggle), while `hovered`/`focused` are transient
 * readings of where the pointer and the keyboard are. `expanded` is their union, which is what the
 * stylesheet paints — the state is deliberately not mirrored into a local width so a hover costs
 * one class change, not a layout of the wall.
 */
export function TvSidebar({ items = DEFAULT_TV_RAIL_ITEMS, onPick }: TvSidebarProps): ReactElement {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [page, setPage] = useState(0);
  /** Bumped when the remote asks for the field; `0` means "nobody asked yet". */
  const [searchFocusToken, setSearchFocusToken] = useState(0);
  /** The item buttons, in paint order — the rail's own ring, kept as refs, never as a query. */
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const expanded = pinned || hovered || focused;
  const pages = Math.max(1, Math.ceil(items.length / TV_SIDEBAR_MAX_ITEMS));
  const safePage = Math.min(page, pages - 1);
  const visible = items.slice(
    safePage * TV_SIDEBAR_MAX_ITEMS,
    safePage * TV_SIDEBAR_MAX_ITEMS + TV_SIDEBAR_MAX_ITEMS,
  );
  const hidden = Math.max(0, items.length - visible.length - safePage * TV_SIDEBAR_MAX_ITEMS);

  const toggle = useCallback((): void => {
    // The toggle flips **pinned**, never the derived state: a click focuses this button first and
    // that focus already made the rail transiently expanded, so reading `expanded` here would
    // collapse on the same click that meant to pin it open.
    setPinned((current) => !current);
    setHovered(false);
    setFocused(false);
  }, []);

  const activate = useCallback(
    (item: TvRailItem): void => {
      if (item.section !== undefined) {
        onPick?.(item.section);
        return;
      }
      if (item.path !== undefined) navigate({ pathname: item.path, search });
    },
    [navigate, onPick, search],
  );

  const activeId = items.find((item) => item.path !== undefined && item.path === pathname)?.id;

  /**
   * The dedicated key (T51 §1): `s` expands the rail and hands the field the focus; Escape closes
   * it again. Both are read from the window so they work wherever the ring happens to be, and both
   * ignore a press that belongs to a text field — typing an `s` in the search must not re-trigger
   * the search.
   */
  const railRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const listener = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      const typing =
        target !== null &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable === true);
      if (typing) return;

      if (event.key === 's' || event.key === 'S') {
        event.preventDefault();
        // One key does both halves of §2: the rail opens and the field is ready to type into.
        setPinned(true);
        setSearchFocusToken((current) => current + 1);
        return;
      }
      if (event.key === 'Escape' && expanded) {
        setPinned(false);
        setHovered(false);
        setFocused(false);
        const inside = railRef.current?.contains(document.activeElement);
        if (inside === true) (document.activeElement as HTMLElement | null)?.blur();
      }
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [expanded]);

  return (
    <aside
      className="tv-sidebar"
      aria-label="Seções da TV"
      data-tv-sidebar
      data-tv-rail
      data-expanded={expanded ? 'true' : 'false'}
      ref={railRef}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onKeyDown={(event) => {
        /*
         * The rail's own ring: ↑/↓ walk the painted items, in paint order. A press the search field
         * already handled stops propagating (it calls `preventDefault`), so ↓ with suggestions open
         * stays in the listbox and ↓ on an empty field lands here — that is how a remote leaves the
         * field for Lançamentos without a pointer.
         */
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        if (event.defaultPrevented) return;
        const index = itemRefs.current.findIndex((element) => element === document.activeElement);
        if (index < 0) {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            itemRefs.current[0]?.focus();
          }
          return;
        }
        event.preventDefault();
        const next = event.key === 'ArrowDown' ? index + 1 : index - 1;
        itemRefs.current[Math.max(0, Math.min(next, visible.length - 1))]?.focus();
      }}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        const next = event.relatedTarget as Node | null;
        if (next === null || !event.currentTarget.contains(next)) setFocused(false);
      }}
    >
      <div className="tv-sidebar-head">
        <span className="tv-sidebar-brand" aria-hidden="true">
          <span className="tv-sidebar-dot" />
          <span className="tv-sidebar-wordmark">at</span>
        </span>
        <button
          type="button"
          className="tv-sidebar-toggle"
          aria-label={expanded ? 'Recolher barra lateral' : 'Expandir barra lateral'}
          aria-expanded={expanded}
          data-tv-rail-toggle
          onClick={toggle}
        >
          <RailChevronIcon expanded={expanded} />
        </button>
      </div>

      {expanded ? (
        <TvRailSearch
          focusToken={searchFocusToken}
          onDismiss={() => {
            setPinned(false);
            setHovered(false);
            setFocused(false);
          }}
        />
      ) : null}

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
              onClick={() => activate(item)}
            >
              <span className="tv-sidebar-icon" aria-hidden="true">
                {item.icon ?? FALLBACK_ICON}
              </span>
              <span className="tv-sidebar-label">{item.label}</span>
            </button>
          </li>
        ))}
      </ol>
      {hidden === 0 ? null : (
        <button
          type="button"
          className="tv-sidebar-more"
          data-tv-sidebar-more
          aria-label={`Mais ${hidden} seções`}
          onClick={() => setPage(safePage + 1 >= pages ? 0 : safePage + 1)}
        >
          +{hidden}
        </button>
      )}
    </aside>
  );
}
