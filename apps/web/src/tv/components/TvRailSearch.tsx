import { useEffect, useRef } from 'react';
import type { KeyboardEvent, ReactElement } from 'react';
import { useTvStage } from '../tvStage';
import { useTvSearch } from '../tvSearch';
import { SearchIcon } from './TvRailIcons';

/**
 * The anime search **field**, inside the TV rail (T51 §2; the results moved out in T66 §2).
 *
 * The rail keeps exactly one control here: a field the system keyboard types into, with the accent
 * ring on `:focus-within`. Everything the field produces — the query, the answers, the status — is
 * painted by the **main area**, as the shelf's own full-size poster tiles under a «Resultados
 * para …» heading. That is the whole correction of T66 §2: a viewer searching on a television is
 * looking at the wall, and a strip of two-column cards inside a 227px sidebar reads as a list
 * hanging under the field, not as an answer.
 *
 * ## The remote
 *
 * - typing is the field's: the debounce (250 ms) and the two-character floor live in `tvSearch`;
 * - `↓`, once there are answers, hands the ring to the results on the wall (`stage.takeRing`), which
 *   is where the arrows walk them and OK opens the preview. With no answers `↓` is the rail's own
 *   key and bubbles to its items, so «Lançamentos» stays one press away;
 * - Enter opens the first answer without leaving the field — the same card the wall's ring sits on;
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
}

export function TvRailSearch({
  autoFocus = false,
  onAutoFocus,
  onDismiss,
}: TvRailSearchProps = {}): ReactElement {
  const search = useTvSearch();
  const stage = useTvStage();

  const inputRef = useRef<HTMLInputElement | null>(null);

  /** The request is answered once, with the browser's focus and nothing else. */
  useEffect(() => {
    if (!autoFocus) return;
    inputRef.current?.focus();
    onAutoFocus?.();
  }, [autoFocus, onAutoFocus]);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') {
      // The answers are on the wall now: ↓ hands the ring over instead of walking a strip that is
      // no longer here. Without answers the press belongs to the rail's own items (it bubbles).
      if (search.results.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      stage.takeRing();
      return;
    }
    if (event.key === 'Enter') {
      const top = search.results[0];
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
