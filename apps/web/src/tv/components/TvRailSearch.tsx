import { useEffect, useRef } from 'react';
import type { KeyboardEvent, ReactElement } from 'react';
import { useTvStage } from '../tvStage';
import { useTvSearch } from '../tvSearch';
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
 *   field the same key closes the rail.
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

  /** The request is answered once, with the browser's focus and nothing else. */
  useEffect(() => {
    if (!autoFocus) return;
    inputRef.current?.focus();
    onAutoFocus?.();
  }, [autoFocus, onAutoFocus]);

  /** What the wall is painting: the typed answers, or the cour while the field is empty. */
  const wallCards = search.active ? search.results : search.browseResults;
  const hasWall = search.active ? search.results.length > 0 : search.browse;

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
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
    if (event.key === 'ArrowDown') {
      // The answers are on the wall now: ↓ hands the ring over instead of walking a strip that is
      // no longer here. Without cards the press belongs to the rail's own items (it bubbles).
      if (!hasWall || wallCards.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      stage.takeRing();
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
    <div className="tv-rail-search" data-tv-rail-search>
      <div className="tv-rail-search-field">
        {onBack === undefined ? null : (
          <button
            ref={backRef}
            type="button"
            className="tv-rail-search-back"
            aria-label="Voltar ao menu"
            onClick={onBack}
            onKeyDown={(event) => {
              // A remote's OK is Enter: the arrow is the same door as the click.
              if (event.key !== 'Enter') return;
              event.preventDefault();
              event.stopPropagation();
              onBack();
            }}
          >
            <BackArrow />
          </button>
        )}
        <span className="tv-rail-search-icon" aria-hidden="true">
          <SearchIcon />
        </span>
        <input
          ref={inputRef}
          className="tv-rail-search-input"
          type="search"
          role="searchbox"
          aria-label="Buscar anime no AniList"
          placeholder="Buscar anime"
          autoComplete="off"
          value={search.term}
          onChange={(event) => search.setTerm(event.target.value)}
          onKeyDown={onKeyDown}
        />
        {search.term === '' ? null : (
          <button
            type="button"
            className="tv-rail-search-clear"
            aria-label="Limpar busca"
            onClick={() => search.clear()}
          >
            ×
          </button>
        )}
      </div>
    </div>
  );
}
