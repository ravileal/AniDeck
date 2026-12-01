import { useCallback, useEffect, useRef, useState } from 'react';
import { searchAnime, SUGGESTION_LIMIT } from '../../../api/series';
import type { AnimeMetadataDTO } from '../../../api/types';
import {
  SUGGESTION_DEBOUNCE_MS,
  SUGGESTION_MIN_CHARS,
  cacheKeyOf,
  rankSuggestions,
  suggestionFromCache,
} from './suggestions';

/**
 * The suggestion list under the search field (T42, T48).
 *
 * The suggestions are the combobox's own state: only the field knows which row is highlighted, and
 * the result panel below must not re-render on every arrow key. The cache is keyed by the
 * normalised prefix, so deleting a character never pays another AniList call.
 *
 * A failed suggestion is silent: the panel has the retry and the message. A type-ahead that paints
 * an error on every keystroke would be worse than no type-ahead.
 */

export interface Suggestions {
  /** The rows the dropdown is showing (already ranked and capped). */
  items: AnimeMetadataDTO[];
  /** The listbox is open. */
  open: boolean;
  /** The highlighted row, `-1` for none. */
  active: number;
  /** `true` when there is something to paint: open **and** at least one row. */
  expanded: boolean;
  setOpen: (open: boolean) => void;
  /** Sets the highlight, or advances it from the current one. */
  setActive: (next: number | ((current: number) => number)) => void;
  /** Drops the pending read and every row (the × / Escape path). */
  reset: () => void;
}

export function useSuggestions(term: string): Suggestions {
  const [items, setItems] = useState<AnimeMetadataDTO[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);

  const requestRef = useRef<AbortController | null>(null);
  const cacheRef = useRef(new Map<string, AnimeMetadataDTO[]>());

  useEffect(() => {
    if (term.length < SUGGESTION_MIN_CHARS) {
      requestRef.current?.abort();
      setItems([]);
      setOpen(false);
      setActive(-1);
      return;
    }

    const cached = suggestionFromCache(cacheRef.current, term);
    if (cached !== null) {
      setItems(cached.slice(0, SUGGESTION_LIMIT));
      setOpen(true);
      setActive(-1);
      return;
    }

    const timer = setTimeout(() => {
      requestRef.current?.abort();
      const controller = new AbortController();
      requestRef.current = controller;
      void searchAnime(term, { signal: controller.signal }).then(
        (found) => {
          if (controller.signal.aborted) return;
          // T48: the dropdown ranks by partial word match before it paints, so `ble` leads with
          // Bleach even when AniList answered a longer, popularity-ordered page.
          const ranked = rankSuggestions(found, term);
          cacheRef.current.set(cacheKeyOf(term), ranked);
          setItems(ranked.slice(0, SUGGESTION_LIMIT));
          setOpen(true);
          setActive(-1);
        },
        () => {
          // Silent: the panel below has the retry and the message.
          if (controller.signal.aborted) return;
          setItems([]);
          setOpen(false);
        },
      );
    }, SUGGESTION_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
    };
  }, [term]);

  useEffect(
    () => () => {
      requestRef.current?.abort();
    },
    [],
  );

  const reset = useCallback((): void => {
    requestRef.current?.abort();
    setItems([]);
    setOpen(false);
    setActive(-1);
  }, []);

  return { items, open, active, expanded: open && items.length > 0, setOpen, setActive, reset };
}
