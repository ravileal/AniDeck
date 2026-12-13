import { useEffect, useRef, useState } from 'react';
import type { FocusEvent, KeyboardEvent, ReactElement } from 'react';
import { HistoryIcon } from '../../pages/components/icons';
import { useTvStage } from '../tvStage';
import { useTvSearch } from '../tvSearch';
import { TV_BACK_KEY_CODE } from '../focus/constants';
import { SearchIcon } from './TvRailIcons';

/**
 * The anime search **field**, inside the TV bar (T51 §2; the results moved out in T66 §2).
 *
 * The rail keeps exactly one control here: a field the system keyboard types into, with the accent
 * ring on `:focus-within`. Everything the field produces — the query, the answers, the status — is
 * painted by the **main area**, as the shelf's own full-size poster tiles under a «Resultados
 * para …» heading. That is the whole correction of T66 §2: a viewer searching on a television is
 * looking at the wall, and a strip of two-column cards inside a 227px sidebar reads as a list
 * hanging under the field, not as an answer.
 *
 * ## The field, since the operator's v5 corrections
 *
 * - an empty field is not an empty wall: it paints the cour (`search.browse`), so opening the search
 *   always gives the viewer cards to walk;
 * - when the bar hands `onBack`, the field carries an **arrow on its left edge** — the way out to the
 *   menu (Biblioteca · Lançamentos · Buscar), by click or by OK on it. `←` at the start of the text
 *   reaches it, so a remote never needs a pointer to leave;
 * - `↓` hands the ring to whatever the wall is painting — the typed answers or the cour — and `Enter`
 *   opens the first of them.
 *
 * ## The remote
 *
 * - typing is the field's: the debounce (250 ms) and the two-character floor live in `tvSearch`;
 * - `↓`, once there are cards, hands the ring to the results on the wall (`stage.takeRing`), which is
 *   where the arrows walk them and OK opens the preview. With no cards `↓` is the rail's own key and
 *   bubbles to its items, so «Lançamentos» stays one press away;
 * - Escape is "limpar tudo": the query, the answers, and the shelf comes back. On an already-empty
 *   field the same key closes the rail;
 * - the remote's Voltar (S56) — raw keyCode 461, or named `BrowserBack`/`GoBack` — is the arrow's
 *   door from anywhere in the row: it closes to the menu (`onBack`) whatever the term holds, exactly
 *   like a click on «Voltar ao menu», and never reaches the clear-first meaning Escape keeps.
 *
 * Choosing an answer navigates to `/tv/anilist/:id`, the **TV** preview — never the desktop page —
 * and keeps the current query string so a laptop preview stays in the 10-foot layout (`?tv=1`). The
 * search never adds anything: adding lives on that preview, which asks which mode the viewer wants
 * (T42).
 */

export interface TvRailSearchProps {
  /**
   * `true` when the rail itself asked for the field — the remote's dedicated key, or a cleared
   * query. The caret goes here, once: the rail clears the request on `onAutoFocus`, because a field
   * that re-claims the focus every time the rail expands would swallow the `←` that came from the
   * wall (T66 §1 lands on the last rail item, not in the field).
   */
  autoFocus?: boolean;
  /** The field took the request; the rail drops it. */
  onAutoFocus?: () => void;
  /** Escape on an already-empty field: the rail closes itself (`limpar` was not what was asked). */
  onDismiss?: () => void;
  /**
   * The way back to the menu of the bar (operator's correction 9, run anime-tracker-ui-v5). Given
   * only by the bar: the field then paints the arrow on its left edge.
   */
  onBack?: () => void;
}

/** The chevron of the way back, pointing at the menu on the left of the bar. */
function BackArrow(): ReactElement {
  return (
    <svg
      width={20}
      height={20}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M14.5 5.5L8 12l6.5 6.5" />
    </svg>
  );
}

/**
 * The remote's Voltar as the stacks actually send it (S56): webOS arrives as raw keyCode 461 with
 * no usable `key`, and some stacks name the press `BrowserBack` or `GoBack` (the naming
 * `TvFailureDialog` already answers). Outside the field those presses are the back verb
 * (`tvActionFor`, `playerKeyOf`); inside the field they matched no `event.key` branch below and
 * did nothing at all. `Escape` is deliberately not here: in the field it keeps its pinned
 * meaning — first press clears («limpar» is not «fechar»), on an empty field it dismisses.
 */
const isRemoteBack = (event: { key: string; keyCode?: number }): boolean =>
  event.keyCode === TV_BACK_KEY_CODE || event.key === 'BrowserBack' || event.key === 'GoBack';

export function TvRailSearch({
  autoFocus = false,
  onAutoFocus,
  onDismiss,
  onBack,
}: TvRailSearchProps = {}): ReactElement {
  const search = useTvSearch();
  const stage = useTvStage();

  const inputRef = useRef<HTMLInputElement | null>(null);
  const backRef = useRef<HTMLButtonElement | null>(null);
  const clearRef = useRef<HTMLButtonElement | null>(null);
  /** The recents dropdown is open while the ring is anywhere inside this control (S63). */
  const [focusedWithin, setFocusedWithin] = useState(false);
  /** The recent rows' pick buttons, in list order — the ↓/↑ walk of S63-down. */
  const pickRefs = useRef<Array<HTMLButtonElement | null>>([]);

  /** The request is answered once, with the browser's focus and nothing else. */
  useEffect(() => {
    if (!autoFocus) return;
    inputRef.current?.focus();
    onAutoFocus?.();
  }, [autoFocus, onAutoFocus]);

  /** What the wall is painting: the typed answers, or the cour while the field is empty. */
  const wallCards = search.active ? search.results : search.browseResults;
  const hasWall = search.active ? search.results.length > 0 : search.browse;

  /** Puts the caret back in the field, always at the end of what it holds. */
  const focusInput = (): void => {
    const input = inputRef.current;
    if (input === null) return;
    /*
     * The caret coming back is the ring coming back (operator's v7 defect 4): after `↓` handed the
     * ring to the answers, «Limpar» or `←` from the clear button put it in the field again — and a
     * card left painted would be a second selection.
     */
    stage.claimRing('field');
    input.focus();
    const end = input.value.length;
    input.setSelectionRange(end, end);
  };

  /*
   * The × at the field's right edge (S63): with a term it is «Limpar» — clears and leaves the
   * caret in the field, exactly as before. Empty, it is the way out: the same door as the
   * arrow (`onBack`, the menu), falling back to `onDismiss` on the rail mount that has no menu.
   */
  const activateX = (): void => {
    if (search.term !== '') {
      search.clear();
      focusInput();
      return;
    }
    (onBack ?? onDismiss)?.();
  };

  /** The dropdown shows only in the top bar (`onBack` present), empty and focused (S63). */
  const showRecents =
    onBack !== undefined && focusedWithin && search.term === '' && search.recents.length > 0;

  const pickRecent = (recent: string): void => {
    search.setTerm(recent);
    focusInput();
  };

  const removeRecent = (recent: string): void => {
    search.removeRecent(recent);
    focusInput();
  };

  /*
   * The dropdown's own key map (S63-down, operator order): ↑/↓ walk the rows clamped at both
   * ends, ↑ out of the first row returns the caret to the field, and the S54/S56 guards keep
   * their pinned meanings from a row too — remote-back is the arrow's door (menu), Escape
   * closes (the term is empty by definition here, so clear-then-close lands on close), and
   * Backspace with no term standing is the way back, never a deletion. Enter activates the
   * focused control, as OK does everywhere in the bar.
   */
  const onRecentKeyDown =
    (index: number, activate: () => void) =>
    (event: KeyboardEvent<HTMLButtonElement>): void => {
      if (isRemoteBack(event)) {
        event.preventDefault();
        event.stopPropagation();
        (onBack ?? onDismiss)?.();
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onDismiss?.();
        return;
      }
      if (event.key === 'Backspace') {
        event.preventDefault();
        event.stopPropagation();
        (onBack ?? onDismiss)?.();
        return;
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        event.stopPropagation();
        pickRefs.current[index + 1]?.focus();
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        if (index === 0) focusInput();
        else pickRefs.current[index - 1]?.focus();
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        activate();
      }
    };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    /*
     * S56: the remote's Voltar is the arrow's door (onBack to the menu, ring on «Buscar»),
     * whatever the term holds — <voltar ≠ limpar>, and Backspace typing below is untouched.
     */
    if (isRemoteBack(event)) {
      event.preventDefault();
      event.stopPropagation();
      (onBack ?? onDismiss)?.();
      return;
    }
    /* S54 item 2: Backspace on an empty field is the way back to the menu (the arrow's door);
     * with a term standing it is typing and never leaves. */
    if (event.key === 'Backspace' && search.term === '' && onBack !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      onBack();
      return;
    }
    if (event.key === 'ArrowLeft' && onBack !== undefined) {
      // At the start of the text `←` has nothing to move: it is the way to the arrow, not a no-op.
      const input = event.currentTarget;
      const atStart = (input.selectionStart ?? 0) === 0 && (input.selectionEnd ?? 0) === 0;
      if (!atStart) return;
      event.preventDefault();
      event.stopPropagation();
      backRef.current?.focus();
      return;
    }
    /*
     * `→` at the end of the text is the way to «Limpar» (run anime-tracker-ui-v6, defect 9): the
     * caret has nowhere to go, so the press belongs to the next control of the row instead of being
     * swallowed. Anywhere else in the text the press is the caret's and never steals the focus.
     */
    if (event.key === 'ArrowRight' && clearRef.current !== null) {
      const input = event.currentTarget;
      const end = input.value.length;
      const atEnd = (input.selectionStart ?? 0) === end && (input.selectionEnd ?? 0) === end;
      if (!atEnd) return;
      event.preventDefault();
      event.stopPropagation();
      clearRef.current.focus();
      return;
    }
    if (event.key === 'ArrowDown') {
      /*
       * S63-down: with the recents dropdown open (empty term, list standing), ↓ enters it —
       * the first row takes the ring instead of the wall. Typing or an empty list keeps the
       * wall hand-over below, exactly as pinned before.
       */
      if (showRecents) {
        event.preventDefault();
        event.stopPropagation();
        pickRefs.current[0]?.focus();
        return;
      }
      // The answers are on the wall now: ↓ hands the ring over instead of walking a strip that is
      // no longer here. Without cards the press belongs to the rail's own items (it bubbles).
      if (hasWall && wallCards.length > 0) {
        event.preventDefault();
        event.stopPropagation();
        stage.takeRing();
        return;
      }
      /*
       * A standing query with no answer is the empty state's row now (run anime-tracker-ui-v6,
       * defect 11): ↓ leaves the field for the first way out instead of staying trapped in the
       * caret. Nothing else to reach (the cour still loading, a closed field): the press bubbles.
       */
      if (!search.active) return;
      const firstAction = document.querySelector<HTMLElement>('[data-tv-empty-action]');
      if (firstAction === null) return;
      event.preventDefault();
      event.stopPropagation();
      firstAction.focus();
      return;
    }
    if (event.key === 'Enter') {
      const top = wallCards[0];
      if (top === undefined) return;
      event.preventDefault();
      search.open(top);
      return;
    }
    if (event.key === 'Escape') {
      // Escape inside the field is "limpar tudo" first; on an already-empty field it is "leave the
      // search", which is the rail closing itself — never a keystroke that does nothing.
      event.preventDefault();
      event.stopPropagation();
      if (search.term !== '') {
        search.clear();
        return;
      }
      inputRef.current?.blur();
      onDismiss?.();
    }
  };

  return (
    <div
      className="tv-rail-search"
      data-tv-rail-search
      onFocus={() => setFocusedWithin(true)}
      onBlur={(event: FocusEvent<HTMLDivElement>) => {
        const next = event.relatedTarget as Node | null;
        if (next !== null && event.currentTarget.contains(next)) return;
        setFocusedWithin(false);
      }}
    >
      {onBack === undefined ? null : (
        <button
          ref={backRef}
          type="button"
          className="tv-rail-search-back"
          aria-label="Voltar ao menu"
          onClick={onBack}
          onKeyDown={(event) => {
            // S56: the remote's Voltar from the arrow is the arrow itself — back to the menu.
            if (isRemoteBack(event)) {
              event.preventDefault();
              event.stopPropagation();
              onBack();
              return;
            }
            // A remote's OK is Enter: the arrow is the same door as the click.
            if (event.key === 'Enter') {
              event.preventDefault();
              event.stopPropagation();
              onBack();
              return;
            }
            // `→` leaves the arrow towards the text it belongs to (defect 8): never a dead end.
            if (event.key === 'ArrowRight') {
              event.preventDefault();
              event.stopPropagation();
              focusInput();
            }
          }}
        >
          <BackArrow />
        </button>
      )}
      <div className="tv-rail-search-main">
        <div className="tv-rail-search-field">
          <span className="tv-rail-search-icon" aria-hidden="true">
            <SearchIcon />
          </span>
          <input
            ref={inputRef}
            className="tv-rail-search-input"
            type="search"
            role="searchbox"
            aria-label="Buscar anime no AniList"
            placeholder="Buscar animes, episodios, personagens..."
            autoComplete="off"
            value={search.term}
            onChange={(event) => search.setTerm(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <button
            ref={clearRef}
            type="button"
            className="tv-rail-search-clear"
            aria-label={search.term === '' ? 'Fechar busca' : 'Limpar busca'}
            onClick={activateX}
            onKeyDown={(event) => {
              /*
               * `←` goes back to the text; OK activates the × (clear with a term, the way out
               * empty — S63). Both swallow the press: the bar and the wall behind it own no part
               * of this row. S56: the remote's Voltar from here is the arrow's door too.
               */
              if (isRemoteBack(event)) {
                event.preventDefault();
                event.stopPropagation();
                (onBack ?? onDismiss)?.();
                return;
              }
              if (event.key === 'ArrowLeft') {
                event.preventDefault();
                event.stopPropagation();
                focusInput();
                return;
              }
              if (event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                activateX();
              }
            }}
          >
            ×
          </button>
        </div>
        {showRecents ? (
          <div className="tv-rail-search-dropdown" data-tv-recent-searches>
            <p className="tv-rail-search-recent-header">Pesquisas recentes</p>
            <ul className="tv-rail-search-recent-list">
              {search.recents.map((recent, index) => (
                <li key={recent} className="tv-rail-search-recent-item">
                  <button
                    type="button"
                    ref={(element) => {
                      pickRefs.current[index] = element;
                    }}
                    className="tv-rail-search-recent-pick"
                    aria-label={recent}
                    onClick={() => pickRecent(recent)}
                    onKeyDown={onRecentKeyDown(index, () => pickRecent(recent))}
                  >
                    <span className="tv-rail-search-recent-clock" aria-hidden="true">
                      <HistoryIcon />
                    </span>
                    <span className="tv-rail-search-recent-term">{recent}</span>
                  </button>
                  <button
                    type="button"
                    className="tv-rail-search-recent-remove"
                    aria-label={`Remover ${recent}`}
                    onClick={() => removeRecent(recent)}
                    onKeyDown={onRecentKeyDown(index, () => removeRecent(recent))}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </div>
  );
}
