import { useCallback } from 'react';
import type { MutableRefObject } from 'react';
import type { NavigateFunction } from 'react-router-dom';
import { searchReturnOf } from '../tvSearchReturn';
import { TV_SHELF_FOCUS, tvFocusMemory } from '../tvFocusMemory';
import type { TvSearch } from '../tvSearch';
import type { TvHomeCard, TvHomeSection } from './types';

/**
 * The page's two verbs, as a hook: open a card, and back out of a query.
 *
 * They are here and not in the page because they are the screen's *decisions* — where OK goes, what
 * the way back remembers, when Escape does nothing — while `TvShelfPage` stays the composition root.
 * A library card opens `/tv/series/:id`; a search result opens the preview at `/tv/anilist/:id`;
 * both write the focus memory, so the way back lands on the card that was opened.
 */
export interface ShelfVerbsOptions {
  view: readonly TvHomeSection[];
  /** The bar's search: its term travels with the route so Voltar reopens it. */
  tvSearch: TvSearch;
  /** The page's search string (`?tv=1`), kept on every navigation. */
  search: string;
  navigate: NavigateFunction;
  /** The viewer took the ring: a late episode read must not pull it back. */
  steered: MutableRefObject<boolean>;
}

export interface ShelfVerbs {
  /** OK on a card at `(section, index)` of what is painted. */
  activateAt: (section: number, index: number) => void;
  /** Escape / 461: clears a standing query; with nothing to clear it does nothing. */
  back: () => void;
}

export function useShelfVerbs(options: ShelfVerbsOptions): ShelfVerbs {
  const { view, tvSearch, search, navigate, steered } = options;

  const activateCard = useCallback(
    (card: TvHomeCard): void => {
      steered.current = true;
      if (card.href === null) return;
      // Written before leaving: the screen hands the same card back on 461. The id is the
      // *section-qualified* one, so the way back lands on the exact card that was opened.
      tvFocusMemory.remember(TV_SHELF_FOCUS, card.id);
      // `?tv=1` travels with the route; a result's term travels in the state, so Voltar reopens it.
      const returnState = searchReturnOf(card.kind, tvSearch.term);
      navigate({ pathname: card.href, search }, { state: returnState });
    },
    [navigate, search, steered, tvSearch.term],
  );

  const activateAt = useCallback(
    (section: number, index: number): void => {
      const card = view[section]?.cards[index];
      if (card !== undefined) activateCard(card);
    },
    [activateCard, view],
  );

  const back = useCallback((): void => {
    if (tvSearch.active) tvSearch.clear();
  }, [tvSearch]);

  return { activateAt, back };
}
