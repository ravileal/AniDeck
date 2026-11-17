import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { SUGGESTION_LIMIT, searchAnime, titleInitials, titleMetaCardLabel } from '../../api/series';
import type { AnimeMetadataDTO } from '../../api/types';
import { rankSuggestions } from '../../pages/components/AnimeSearchPanel';
import { SearchIcon } from './TvRailIcons';

/**
 * The anime search **inside the TV rail** (T51 §2).
 *
 * The field used to be a sticky bar on top of the shelf. That is a mouse shape: on a 10-foot screen
 * it ate the band a card had to land in, and it made the rail a list of labels while the one control
 * a viewer needs sat outside it. Now the field is the first thing the expanded rail paints, and it
 * behaves like the desktop's combobox:
 *
 * - suggestions while the viewer types (250 ms of silence, at least two characters — the same floors
 *   the desktop uses), ranked by partial word match so `ble` leads with Bleach;
 * - Enter opens the highlighted suggestion, or the first one when nothing is highlighted;
 * - the × button and Escape are the same "limpar tudo": term, list and focus back in the field.
 *
 * Choosing a result navigates to `/tv/anilist/:id`, the **TV** preview — never the desktop page —
 * and keeps the current query string so a laptop preview stays in the 10-foot layout (`?tv=1`).
 * The search never adds anything: adding lives on that preview page, which asks which mode the
 * viewer wants (T42).
 */

/** `250 ms` of silence before the rail asks AniList — the desktop's suggestion debounce. */
export const TV_RAIL_SEARCH_DEBOUNCE_MS = 250;

/** Below two characters the term is not a query and never reaches the api. */
export const TV_RAIL_SEARCH_MIN_CHARS = 2;

export interface TvRailSearchProps {
  /**
   * Increments when the remote asks for the field (the rail's dedicated key). `0` means "just
   * mounted for a hover" — the field must not steal focus from a pointer that only passed by.
   */
  focusToken?: number;
  /** Escape on an already-empty field: the rail closes itself (`limpar` was not what was asked). */
  onDismiss?: () => void;
}

export function TvRailSearch({ focusToken = 0, onDismiss }: TvRailSearchProps = {}): ReactElement {
  const navigate = useNavigate();
  const { search } = useLocation();
  const [term, setTerm] = useState('');
  const [suggestions, setSuggestions] = useState<AnimeMetadataDTO[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  /**
   * The listbox is **portalled** to `document.body`: the rail clips its own overflow (that is the
   * no-scroller rule), so a dropdown living inside it would be cut off at the rail's edge. It is
   * positioned against the field with `position: fixed`, and the caret stays in the field because
   * the option's `mousedown` is prevented.
   */
  const [anchor, setAnchor] = useState<{ top: number; left: number; width: number } | null>(null);
  const listId = useRef(`tv-rail-search-${Math.random().toString(36).slice(2, 8)}`).current;
  const optionId = (index: number): string => `${listId}-option-${index}`;

  const query = term.trim();

  useEffect(() => {
    if (query.length < TV_RAIL_SEARCH_MIN_CHARS) {
      setSuggestions([]);
      setOpen(false);
      setActive(-1);
      setSearching(false);
      setFailed(false);
      return undefined;
    }

    const controller = new AbortController();
    setSearching(true);
    const timer = window.setTimeout(() => {
      searchAnime(query, { signal: controller.signal }).then(
        (found) => {
          if (controller.signal.aborted) return;
          setSuggestions(rankSuggestions(found, query).slice(0, SUGGESTION_LIMIT));
          setOpen(true);
          setActive(-1);
          setSearching(false);
          setFailed(false);
        },
        () => {
          if (controller.signal.aborted) return;
          setSuggestions([]);
          setOpen(false);
          setSearching(false);
          setFailed(true);
        },
      );
    }, TV_RAIL_SEARCH_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  useEffect(() => {
    if (focusToken <= 0) return;
    const input = inputRef.current;
    input?.focus();
  }, [focusToken]);

  /** Keeps the portalled listbox under the field while the rail animates open or the window moves. */
  useEffect(() => {
    const place = (): void => {
      const input = inputRef.current;
      if (input === null) return;
      const rect = input.getBoundingClientRect();
      setAnchor({ top: rect.bottom + 6, left: rect.left, width: rect.width });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open, term, focusToken, suggestions.length]);

  const openResult = useCallback(
    (anime: AnimeMetadataDTO): void => {
      setOpen(false);
      setActive(-1);
      // The query travels with the route: `?tv=1` keeps a laptop preview in the 10-foot layout.
      navigate({ pathname: `/tv/anilist/${anime.anilistId}`, search });
    },
    [navigate, search],
  );

  const clearTerm = useCallback((): void => {
    setTerm('');
    setSuggestions([]);
    setOpen(false);
    setActive(-1);
    inputRef.current?.focus();
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') {
      if (suggestions.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(true);
      setActive((current) => (current < suggestions.length - 1 ? current + 1 : 0));
      return;
    }
    if (event.key === 'ArrowUp') {
      if (suggestions.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(true);
      setActive((current) => (current > 0 ? current - 1 : suggestions.length - 1));
      return;
    }
    if (event.key === 'Enter') {
      const picked = suggestions[active >= 0 ? active : 0];
      if (picked === undefined) return;
      event.preventDefault();
      openResult(picked);
      return;
    }
    if (event.key === 'Escape') {
      // Escape inside the field is "limpar tudo" first; on an already-empty field it is "leave the
      // search", which is the rail closing itself — never a keystroke that does nothing.
      event.preventDefault();
      event.stopPropagation();
      if (term !== '') {
        clearTerm();
        return;
      }
      inputRef.current?.blur();
      onDismiss?.();
    }
  };

  const expanded = open && suggestions.length > 0;

  return (
    <div className="tv-rail-search" data-tv-rail-search>
      <span className="tv-rail-search-icon" aria-hidden="true">
        <SearchIcon />
      </span>
      <input
        ref={inputRef}
        className="tv-rail-search-input"
        type="search"
        role="combobox"
        aria-label="Buscar anime no AniList"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-haspopup="listbox"
        aria-activedescendant={expanded && active >= 0 ? optionId(active) : undefined}
        placeholder="Buscar anime"
        value={term}
        onChange={(event) => setTerm(event.target.value)}
        onKeyDown={onKeyDown}
        onFocus={() => {
          if (suggestions.length > 0) setOpen(true);
        }}
      />
      {term === '' ? null : (
        <button
          type="button"
          className="tv-rail-search-clear"
          aria-label="Limpar busca"
          onClick={clearTerm}
        >
          ×
        </button>
      )}

      {searching ? (
        <p className="tv-rail-search-status" role="status">
          Buscando…
        </p>
      ) : failed ? (
        <p className="tv-rail-search-status" role="status">
          A busca falhou.
        </p>
      ) : query.length >= TV_RAIL_SEARCH_MIN_CHARS && !expanded ? (
        <p className="tv-rail-search-status" role="status">
          {`Nenhum resultado para «${query}».`}
        </p>
      ) : null}

      {expanded
        ? createPortal(
            <ul
              id={listId}
              role="listbox"
              aria-label="Sugestões de anime"
              className="tv-rail-search-list"
              style={
                anchor === null
                  ? undefined
                  : { top: anchor.top, left: anchor.left, width: anchor.width }
              }
            >
              {suggestions.map((anime, index) => (
                <li
                  key={anime.anilistId}
                  id={optionId(index)}
                  role="option"
                  aria-selected={index === active}
                >
                  <button
                    type="button"
                    className="tv-rail-search-option"
                    data-active={index === active ? 'true' : 'false'}
                    // Keep the field focused: the click is the choice, not a blur then a closed list.
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => openResult(anime)}
                  >
                    <span className="tv-rail-search-cover">
                      {anime.coverImage === null ? (
                        titleInitials(anime.titleRomaji)
                      ) : (
                        <img src={anime.coverImage} alt="" loading="lazy" />
                      )}
                    </span>
                    <span className="tv-rail-search-text">
                      <span className="tv-rail-search-title">{anime.titleRomaji}</span>
                      <span className="tv-rail-search-meta">{titleMetaCardLabel(anime)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>,
            document.body,
          )
        : null}
    </div>
  );
}
