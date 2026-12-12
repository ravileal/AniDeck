import { useCallback, useRef } from 'react';
import type { MutableRefObject } from 'react';
import type { NavigateFunction } from 'react-router-dom';
import { focusTvSearchField } from '../focus/dom';
import { searchReturnOf } from '../tvSearchReturn';
import { useTvPageHistory } from '../tvPageHistory';
import { TV_SHELF_FOCUS, tvFocusMemory } from '../tvFocusMemory';
import type { TvSearch } from '../tvSearch';
import type { TvHomeCard, TvHomeSection } from './types';
import { useShelfPlay } from './useShelfPlay';

/**
 * The page's two verbs, as a hook: open a card, and back out of a query.
 *
 * They are here and not in the page because they are the screen's *decisions* — where OK goes, what
 * the way back remembers, when Escape does nothing — while `TvShelfPage` stays the composition root.
 *
 * **An episode card is the episode.** A card that names an episode («Lançando recentemente»,
 * «Continue assistindo») goes through `useShelfPlay`: playable now opens the player on the spot;
 * not yet queues it through `watch` («assistir enquanto baixa», the series screen's own meaning of
 * OK on an episode), paints the wait, and opens the player when playback mounts. Only a card with
 * no episode to name falls back to the series screen. A library or search card never reads
 * playback: its OK always opens the series/preview.
 *
 * A double OK while the first read is in flight is swallowed: the second press would fetch and
 * navigate twice for the same card.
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
  /**
   * Escape / 461: clears a standing query first (the search is undone before any page); with
   * nothing to clear, unwinds to the page visited before the shelf, or stays on a deep link.
   */
  back: () => void;
  /** The watch-and-wait overlay while an episode is queued/preparing, or why it failed. */
  pendingPlay: { message: string; error: boolean } | null;
}

export function useShelfVerbs(options: ShelfVerbsOptions): ShelfVerbs {
  const { view, tvSearch, search, navigate, steered } = options;
  const history = useTvPageHistory();
  const opening = useRef(false);
  const { pendingPlay, playEpisode } = useShelfPlay(navigate);

  const openSeries = useCallback(
    (card: TvHomeCard): void => {
      if (card.href === null) return;
      // `?tv=1` travels with the route; a result's term travels in the state, so Voltar reopens it.
      const returnState = searchReturnOf(card.kind, tvSearch.term);
      navigate({ pathname: card.href, search }, { state: returnState });
    },
    [navigate, search, tvSearch.term],
  );

  const activateCard = useCallback(
    (card: TvHomeCard): void => {
      steered.current = true;
      // Written before leaving: the screen hands the same card back on 461. The id is the
      // *section-qualified* one, so the way back lands on the exact card that was opened.
      tvFocusMemory.remember(TV_SHELF_FOCUS, card.id);

      const episodeId = card.episodeId ?? null;
      if (episodeId === null) {
        // A series/preview card has nothing to ask the api: the press navigates **now**, in the
        // same event, exactly as it always did.
        openSeries(card);
        return;
      }

      // A double OK while the first read is in flight is swallowed: the second press would fetch
      // and navigate twice for the same card.
      if (opening.current) return;
      opening.current = true;
      void playEpisode(card, episodeId)
        .then((played) => {
          if (!played) openSeries(card);
        })
        .finally(() => {
          opening.current = false;
        });
    },
    [openSeries, playEpisode, steered],
  );

  const activateAt = useCallback(
    (section: number, index: number): void => {
      const card = view[section]?.cards[index];
      if (card !== undefined) activateCard(card);
    },
    [activateCard, view],
  );

  const back = useCallback((): void => {
    if (!tvSearch.active) {
      /* S57: nothing of the search to undo — unwind to the page visited before the shelf. */
      const target = history.popPrevious();
      if (target !== null) navigate(target);
      return;
    }
    tvSearch.clear();
    /*
     * The term is cleared and the caret goes back to the field that owns it (run
     * anime-tracker-ui-v4): the press happened on the wall, but the viewer was searching, and
     * leaving the browser focus on a card made the first Escape look like it had closed the
     * search instead of emptying it.
     */
    focusTvSearchField();
  }, [history, navigate, tvSearch]);

  return { activateAt, back, pendingPlay };
}
