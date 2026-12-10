import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTvStage } from '../tvStage';
import { useTvSearch } from '../tvSearch';
import { RailChevronIcon } from './TvRailIcons';
import { TvRailSearch } from './TvRailSearch';
import { railKeyDown } from './tv-rail/railKeys';
import { DEFAULT_TV_RAIL_ITEMS, RailItemList, TV_SIDEBAR_MAX_ITEMS } from './tv-rail/railItems';
import type { TvRailItem } from './tv-rail/railItems';
import { useRailHandover } from './tv-rail/useRailHandover';
import { useRailKeys } from './tv-rail/useRailKeys';
import { useRailState } from './tv-rail/useRailState';

export { DEFAULT_TV_RAIL_ITEMS, TV_SIDEBAR_MAX_ITEMS };
export type { TvRailItem };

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
 *
 * The three moving parts live beside this file, one per concern: `tv-rail/useRailState` (the
 * two widths), `tv-rail/useRailKeys` and `tv-rail/railKeys` (the remote) and
 * `tv-rail/useRailHandover` (the stage counters).
 */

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

/** The rail itself. */
export function TvSidebar({
  items = DEFAULT_TV_RAIL_ITEMS,
  onPick,
  onExpandedChange,
}: TvSidebarProps): ReactElement {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const stage = useTvStage();
  const tvSearch = useTvSearch();
  const rail = useRailState();
  const [page, setPage] = useState(0);
  /** The item buttons, in paint order — the rail's own ring, kept as refs, never as a query. */
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  /** The item the ring was last on, by id: a page change must not lose the way back (T66 §1). */
  const lastItemId = useRef<string | null>(null);
  const railRef = useRef<HTMLElement | null>(null);

  const pages = Math.max(1, Math.ceil(items.length / TV_SIDEBAR_MAX_ITEMS));
  const safePage = Math.min(page, pages - 1);
  const visible = items.slice(
    safePage * TV_SIDEBAR_MAX_ITEMS,
    safePage * TV_SIDEBAR_MAX_ITEMS + TV_SIDEBAR_MAX_ITEMS,
  );
  const hidden = Math.max(0, items.length - visible.length - safePage * TV_SIDEBAR_MAX_ITEMS);

  /*
   * T69: the wall follows the rail. The rail is still the source of truth for its own width — the
   * pointer, the focus and the remote all move it — but the *room* it gets is the shell's flex row,
   * so the state is reported up and the slot that reserves it animates with the same 180 ms.
   *
   * A **layout** effect, not a passive one: the shell's state update lands in a re-render before the
   * browser paints, so the rail's attribute and the slot's arrive in the same frame and the two
   * width transitions start together. With a passive effect the slot started a frame late and the
   * rail visibly led it for the first ~80 ms of the push.
   */
  useLayoutEffect(() => {
    onExpandedChange?.(rail.expanded);
  }, [onExpandedChange, rail.expanded]);

  useRailKeys({
    expanded: rail.expanded,
    railRef,
    onOpenField: rail.openField,
    onCollapse: rail.collapse,
  });

  useRailHandover({
    railToken: stage.railToken,
    fieldToken: tvSearch.fieldToken,
    gridToken: stage.gridToken,
    gridIntent: stage.gridIntent,
    visible,
    itemRefs,
    lastItemId,
    onOpenField: rail.openField,
    onCollapse: rail.collapse,
    clearFieldRequest: rail.clearFieldRequest,
  });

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

  return (
    <aside
      className="tv-sidebar"
      aria-label="Seções da TV"
      data-tv-sidebar
      data-tv-rail
      data-expanded={rail.expanded ? 'true' : 'false'}
      ref={railRef}
      onMouseEnter={() => rail.hover(true)}
      onMouseLeave={() => rail.hover(false)}
      onKeyDown={railKeyDown({ stage, itemRefs, painted: visible.length })}
      onFocus={() => rail.focus(true)}
      onBlur={(event) => {
        const next = event.relatedTarget as Node | null;
        if (next === null || !event.currentTarget.contains(next)) rail.focus(false);
      }}
    >
      <div className="tv-sidebar-head">
        <span className="tv-sidebar-brand" aria-hidden="true">
          <img className="tv-sidebar-logo" src="/brand/anideck-mark.webp" alt="" />
          <span className="tv-sidebar-wordmark">at</span>
        </span>
        <button
          type="button"
          className="tv-sidebar-toggle"
          aria-label={rail.expanded ? 'Recolher barra lateral' : 'Expandir barra lateral'}
          aria-expanded={rail.expanded}
          data-tv-rail-toggle
          onClick={rail.toggle}
        >
          <RailChevronIcon expanded={rail.expanded} />
        </button>
      </div>

      {rail.expanded ? (
        <TvRailSearch
          autoFocus={rail.fieldRequest}
          onAutoFocus={rail.clearFieldRequest}
          onDismiss={rail.collapse}
        />
      ) : null}

      <RailItemList
        visible={visible}
        activeId={activeId}
        itemRefs={itemRefs}
        lastItemId={lastItemId}
        onActivate={activate}
      />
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
