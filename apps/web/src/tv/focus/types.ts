/**
 * The TV ring's vocabulary.
 *
 * A remote has five keys that matter and no mouse: Chromium does *not* move focus with the arrow
 * keys, so the ring is ours to run. The model is one flat list of cards per shelf, with the cards of
 * one shelf laid out in lines of `columns` — and `columns` is measured from the real layout, never
 * hard-coded, because the same screen has to answer at 1920×1080 (six 320px cards plus gutters), at
 * 1280×720 (four) and on a phone (one).
 *
 * Everything here is a *type*: the pure walks live in `geometry`, `columns` and `stopMap`, the React
 * shell in `useTvFocus`, and this file is what all of them speak. Keeping the words in one place is
 * what lets the split stay a split — a screen imports `TvFocus` and `TvStopMap` from
 * `tv/useTvFocus`, whatever module inside `focus/` happens to own them.
 */

/** The four arrows as `KeyboardEvent.key` spells them. */
export type TvArrowKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

/** Which way one row is walked: a shelf line is horizontal, a column of episodes is vertical. */
export type TvRowAxis = 'horizontal' | 'vertical';

/**
 * The axis of one row of the explicit stop map (T51 §3). A `grid` row is a wall of stops, walked in
 * lines of `columns`; the other two are a single line and a single column.
 */
export type TvStopAxis = TvRowAxis | 'grid';

/**
 * How the screen lays its rows out (T37/F5). `shelf` is F1/F2: rows are lines of cards, ↑/↓ change
 * line or shelf and ←/→ walk the line. `columns` is the series screen: every row is a *column* of
 * the two-column layout, each column is walked along its own axis (the chips row sideways, the
 * episode list up and down), and the key of the *other* axis switches column.
 */
export type TvLayout = 'shelf' | 'columns';

/** What one key press means to the ring. `null` from `tvActionFor` means "not ours". */
export type TvAction = TvArrowKey | 'activate' | 'back';

/** One stop of the ring: which shelf, which card inside it. */
export interface TvFocus {
  row: number;
  index: number;
}

/**
 * One row of the explicit stop map (T46 §1).
 *
 * The map is the screen's own statement of where the ring goes, in the order the *screen* decided
 * instead of the order the DOM happens to have. Each row declares its axis (a horizontal line or a
 * vertical list) and, for a press across that axis, which row it hands over to. `null`/absent means
 * "this key stops here" — the one reading that never invents a stop the layout does not have.
 *
 * The series screen's map is the reason this exists: its removal stop is a row of its own below the
 * chips, so ← from the season can never clamp its way onto it and ↑ from it can never climb into an
 * episode's `Excluir` action. Neither answer depends on `querySelectorAll`, which would also have to
 * agree with CSS `order` and with nodes that are painted but not controls.
 */
export interface TvStopMapRow {
  /**
   * `horizontal` walks a line, `vertical` walks a list, and `grid` walks a *wall*: the stops are
   * laid out in lines of `columns`, ←/→ walk the line and ↑/↓ change line by the real column count.
   * A grid row is what `/tv/season` needs — a header of tabs above twelve posters that wrap into
   * two lines at 1080p and three at 900px — and no other axis can state it.
   */
  axis: TvStopAxis;
  /** How many stops the row holds. A row with no stop answers nothing. */
  count: number;
  /** Row reached on ↑, ↓, ← and → when that key crosses this row's axis. */
  up?: number | null;
  down?: number | null;
  left?: number | null;
  right?: number | null;
}

/** The explicit stop graph, one entry per row, in the screen's own reading order. */
export type TvStopMap = readonly TvStopMapRow[];

/** What `useTvFocus` needs from the screen that installs the ring. */
export interface UseTvFocusOptions {
  /** Card count per row, in the order the rows are rendered (`shelf` lines or `columns`). */
  rows: readonly number[];
  /**
   * Column count per shelf. Omitted (the app's case) means "measure the DOM"; a number or a
   * per-row function exists so a test can state the layout it is testing instead of faking rects.
   * Unused by the `columns` layout, where the axis decides the direction instead of a grid.
   */
  columns?: number | ((row: number) => number);
  /**
   * The layout the screen uses. `shelf` (default) is F1/F2's grid of lines; `columns` is F5's
   * two-column series screen, where a row is a column and each one is walked along its own axis.
   */
  layout?: TvLayout;
  /**
   * Axis per row, for the `columns` layout. Omitted rows default to `vertical` (an episode list);
   * the chips row declares `horizontal` so ←/→ walk it and → leaves to the episode list.
   */
  axes?: readonly TvRowAxis[];
  /**
   * Explicit stop map (T46 §1). When present it replaces the generic `columns` walk: the screen says
   * which row each arrow hands over to instead of the hook inferring it from adjacency. `rows` is
   * still what the focus validation and the empty-screen fallback read.
   */
  map?: TvStopMap;
  /** `false` detaches the keys (a modal, a screen that owns its own input). Default: attached. */
  enabled?: boolean;
  /**
   * Where the ring should start, when the screen knows better than the top-left card: coming back
   * from the player is a fresh document (F3), so the stop the viewer left is restored from
   * `tvFocusMemory` and handed here. Ignored when it points past the end of what is rendered — the
   * shelves are live, and a remembered card may have left the library meanwhile.
   */
  initial?: TvFocus | null;
  /** OK/Enter on a stop. Called once per press, never from a state updater. */
  onActivate?: (focus: TvFocus) => void;
  /** Escape or keyCode 461: climb one level. */
  onBack?: () => void;
}

/** What the ring hands back to the screen that installed it. */
export interface TvFocusApi {
  /** The stop the ring is on; `null` before the first shelf has a card. */
  focused: TvFocus | null;
  /** `data-focused` for the card at this stop — the CSS hook the ring paints with. */
  isFocused: (row: number, index: number) => boolean;
  /** Ref callback for a card: it is how the ring finds the element to focus and measure. */
  registerCard: (row: number, index: number) => (element: HTMLElement | null) => void;
  /**
   * Says the viewer has taken the screen: from now on the ring only moves on a press.
   *
   * `initial` is followed until the first interaction, because a screen's lists arrive separately
   * and the first paint's "on deck" card is not the one of a moment later. A press on a row's own
   * control is that interaction even though it moves nothing — and that is exactly the case the TV
   * measured (T83 §3): a viewer who pressed the trash of the on-deck episode had the ring silently
   * carried to another row 375 ms later, when the season read changed which episode is on deck.
   */
  claim: () => void;
  /**
   * Moves the ring to a stop the *pointer* picked (T40 §1).
   *
   * A mouse is not a remote: the ring used to be keyboard-only, so a click never moved
   * `data-focused` and the screen and the pointer could disagree about what was selected. The screen
   * calls this on pointerdown before activating, which is what makes one click enough.
   */
  focusOn: (row: number, index: number) => void;
}
