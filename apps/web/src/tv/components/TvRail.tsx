import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTvStage } from '../tvStage';
import { useTvSearch } from '../tvSearch';
import { LaunchIcon, LibraryIcon, RailChevronIcon } from './TvRailIcons';
import { TvRailSearch } from './TvRailSearch';

/**
 * The TV rail (T51 §1) — a real sidebar, not a column of labels.
 *
 * ## Collapsed by default, two widths, and the wall follows
 *
 * The rail paints 88px of icons and grows to 264px when the viewer actually wants it: the pointer
 * enters it, something inside it takes focus, or the remote presses its dedicated key. The
 * expansion is a **CSS** transition on the rail's own box, and since T69 the slot beside it
 * (`.tv-rail-slot`) animates the same 88→264 step with the same 180 ms, so the main area starts
 * after whichever width the rail is painting and the grids reflow inside it. Before T69 the slot
 * reserved only the collapsed 88px and the open rail painted over the first column of cards.
 *
 * The rail itself stays `position: absolute` inside the slot on an opaque background: the push
 * comes from the single slot box, and the rail never becomes a transparent sheet over content that
 * is still reflowing. The state is reported up through `onExpandedChange` and is never mirrored
 * into a local copy of the width — one owner, one box.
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
 * over the wall. Since T66 §2 the rail carries the field and **only** the field — the answers are
 * painted by the main area as the shelf's own tiles, so nothing in this sidebar is ever a list of
 * results. The remote's path through it is one dedicated key — `s` opens the rail and puts the caret
 * in the field — and ↓ on the field hands the ring to the results on the wall (or, with no query, to
 * the items below). Escape empties the field first and closes the rail on the second press, so the
 * key never becomes a dead end.
 *
 * ## No scroller
 *
 * §5 of the T46 spec is still law here: `overflow-y: hidden` in the stylesheet, and more items than
 * `TV_SIDEBAR_MAX_ITEMS` are **paged** by the `+N` control instead of growing a scrollbar a remote
 * cannot operate.
 *
 * ## The far left, and back (T66 §1)
 *
 * The rail *is* the left edge of the screen, so it is where a `←` pressed on the leftmost column of
 * a grid lands: the wall asks the shell for the hand-over, the shell bumps a counter, and the rail
 * focuses the item it was last on (Biblioteca the first time) — focusing an item expands the rail,
 * which is the visual answer the viewer asked for. `→` on an item is the way back: the shell tells
 * the grid to take the ring on the line it left from. Both halves are counts on the shell's stage
 * (`tvStage.ts`), so the rail never holds a reference to the wall.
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
  /**
   * The rail's expansion, reported to whoever shares its row (T69). The rail owns the state — the
   * pointer, the focus and the remote all move it — and the shell owns the box that reserves the
   * room, so this is the one wire between them.
   */
  onExpandedChange?: (expanded: boolean) => void;
}

/**
 * The rail itself.
 *
 * `pinned` is the viewer's own decision (the toggle), while `hovered`/`focused` are transient
 * readings of where the pointer and the keyboard are. `expanded` is their union, which is what the
 * stylesheet paints — the state is never mirrored into a local width: the slot that reserves the
 * room reads it through `onExpandedChange` and the two boxes animate one step (T69).
 */
export function TvSidebar({
  items = DEFAULT_TV_RAIL_ITEMS,
  onPick,
  onExpandedChange,
}: TvSidebarProps): ReactElement {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const stage = useTvStage();
  const tvSearch = useTvSearch();
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [page, setPage] = useState(0);
  /** `true` while the rail is asking the field for the caret (the `s` key, a cleared query). */
  const [fieldRequest, setFieldRequest] = useState(false);
  /** The item buttons, in paint order — the rail's own ring, kept as refs, never as a query. */
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  /** The item the ring was last on, by id: a page change must not lose the way back (T66 §1). */
  const lastItemId = useRef<string | null>(null);

  /*
   * Two widths, and the rail gets out of the wall's way when the ring leaves it (T66 §2): a ↓ that
   * hands the ring to the results closes the rail, because the expanded rail paints *over* the wall
   * (T51 §1) and a query's answers are read there, not behind the sidebar. Escape and `s` bring the
   * field back.
   */
  const expanded = pinned || hovered || focused;
  const pages = Math.max(1, Math.ceil(items.length / TV_SIDEBAR_MAX_ITEMS));
  const safePage = Math.min(page, pages - 1);
  const visible = items.slice(
    safePage * TV_SIDEBAR_MAX_ITEMS,
    safePage * TV_SIDEBAR_MAX_ITEMS + TV_SIDEBAR_MAX_ITEMS,
  );
  const hidden = Math.max(0, items.length - visible.length - safePage * TV_SIDEBAR_MAX_ITEMS);

  /*
   * T69: the wall follows the rail. The rail is still the source of truth for its own width — the
   * pointer, the focus and the remote all set `pinned`/`hovered`/`focused` here — but the *room* it
   * gets is the shell's flex row, so the state is reported up and the slot that reserves it animates
   * with the same 180 ms.
   *
   * A **layout** effect, not a passive one: the shell's state update lands in a re-render before the
   * browser paints, so the rail's attribute and the slot's arrive in the same frame and the two
   * width transitions start together. With a passive effect the slot started a frame late and the
   * rail visibly led it for the first ~80 ms of the push.
   */
  useLayoutEffect(() => {
    onExpandedChange?.(expanded);
  }, [expanded, onExpandedChange]);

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
        setFieldRequest(true);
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

  /**
   * The grid's `←` landed here (T66 §1): the rail takes the ring. The item it was last on wins, so
   * a viewer who left from «Lançamentos» comes back to «Lançamentos»; the first item is the answer
   * the first time. Focusing the button is also what expands the rail — `onFocus` below.
   */
  useEffect(() => {
    if (stage.railToken <= 0) return;
    const painted = visible.map((item) => item.id);
    const index = lastItemId.current === null ? -1 : painted.indexOf(lastItemId.current);
    const target = index >= 0 ? index : 0;
    lastItemId.current = visible[target]?.id ?? null;
    // The ring came from the wall: it lands on an item, not in the field.
    setFieldRequest(false);
    itemRefs.current[target]?.focus();
    // `visible` is deliberately not a dependency: the hand-over happens on the counter, and a page
    // change while the rail is focused must not move the ring on its own.
  }, [stage.railToken]);

  /**
   * A cleared search asks for the caret (T66 §2). The field only exists while the rail is expanded —
   * it *is* the rail's first row — so the request is also what opens it: Escape on a result must not
   * leave the viewer holding a wall and no way to type the next query.
   */
  useEffect(() => {
    if (tvSearch.fieldToken <= 0) return;
    setPinned(true);
    setFieldRequest(true);
  }, [tvSearch.fieldToken]);

  /**
   * The ring went to the results (T66 §2): the rail steps back to its 88px so the wall it just
   * answered is readable. Nothing is lost — the query stays in the shell, so the answers stay on the
   * wall and `s`/Escape reopen the field on the same term.
   */
  useEffect(() => {
    if (stage.gridToken <= 0 || stage.gridIntent !== 'field') return;
    setPinned(false);
    setHovered(false);
    setFocused(false);
  }, [stage.gridIntent, stage.gridToken]);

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
         * `→` on an item is the way back to the wall (T66 §1): the shell tells the grid to take the
         * ring on the line it left from. `←` is the left edge of the screen and has nowhere to go.
         */
        if (event.key === 'ArrowRight' && stage.hasRail) {
          const inside = itemRefs.current.indexOf(document.activeElement as HTMLButtonElement) >= 0;
          if (!inside) return;
          event.preventDefault();
          event.stopPropagation();
          stage.leaveRail();
          return;
        }

        /*
         * The rail's own ring: ↑/↓ walk the painted items, in paint order. A press the search field
         * already handled stops propagating (it calls `preventDefault`), so ↓ with results on the
         * wall stays the field's and ↓ on an empty one lands here — that is how a remote leaves the
         * search for Lançamentos without a pointer.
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
          autoFocus={fieldRequest}
          onAutoFocus={() => setFieldRequest(false)}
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
              onFocus={() => {
                lastItemId.current = item.id;
              }}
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
