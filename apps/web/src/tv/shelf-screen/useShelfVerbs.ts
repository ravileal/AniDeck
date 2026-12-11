import { useCallback, useRef } from 'react';
import type { MutableRefObject } from 'react';
import type { NavigateFunction } from 'react-router-dom';
import { getPlayback } from '../../api/playback';
import { playbackTarget } from '../../player/playbackTarget';
import { focusTvSearchField } from '../focus/dom';
import { playerLabel } from '../seriesNavigation';
import { searchReturnOf } from '../tvSearchReturn';
import { tvPlayState } from '../tvPlayState';
import { TV_SHELF_FOCUS, tvFocusMemory } from '../tvFocusMemory';
import type { TvSearch } from '../tvSearch';
import type { TvHomeCard, TvHomeSection } from './types';

/**
 * The page's two verbs, as a hook: open a card, and back out of a query.
 *
 * They are here and not in the page because they are the screen's *decisions* — where OK goes, what
 * the way back remembers, when Escape does nothing — while `TvShelfPage` stays the composition root.
 *
 * **An episode card is the episode.** A card that names an episode («Lançando recentemente»,
 * «Continue assistindo») asks the api whether *that* episode is playable and, when it is, mounts
 * `/tv/play` with the answer it just received — the viewer pressed OK on the frame they saw, not on
 * the series. Only when the answer names nothing playable (or the read fails) does the press fall
 * back to the series screen, which is where adding/downloading lives. A library or search card never
 * reads playback: its OK always opens the series/preview.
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
  /** Escape / 461: clears a standing query; with nothing to clear it does nothing. */
  back: () => void;
}

export function useShelfVerbs(options: ShelfVerbsOptions): ShelfVerbs {
  const { view, tvSearch, search, navigate, steered } = options;
  const opening = useRef(false);

  const openSeries = useCallback(
    (card: TvHomeCard): void => {
      if (card.href === null) return;
      // `?tv=1` travels with the route; a result's term travels in the state, so Voltar reopens it.
      const returnState = searchReturnOf(card.kind, tvSearch.term);
      navigate({ pathname: card.href, search }, { state: returnState });
    },
    [navigate, search, tvSearch.term],
  );

  const openEpisode = useCallback(
    async (card: TvHomeCard, episodeId: number): Promise<boolean> => {
      try {
        const playback = await getPlayback('episode', episodeId);
        if (playbackTarget(playback) === null) return false;
        navigate('/tv/play', {
          state: tvPlayState({
            playback,
            title: playerLabel(card.season ?? 0, card.number ?? 0, card.title),
            seriesId: card.seriesId,
            episodeId,
            // The play was born on the home: Voltar returns here, not to the series page
            // (run anime-tracker-ui-v6, defeito 10). The card is already remembered above, so the
            // ring lands back on it.
            returnTo: '/tv',
          }),
        });
        return true;
      } catch {
        // A 503 `player_disabled`, a 404 or a transport failure all mean the same thing here: the
        // episode cannot open now, so the press keeps its non-player meaning (the series screen).
        return false;
      }
    },
    [navigate],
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
      void openEpisode(card, episodeId)
        .then((played) => {
          if (!played) openSeries(card);
        })
        .finally(() => {
          opening.current = false;
        });
    },
    [openEpisode, openSeries, steered],
  );

  const activateAt = useCallback(
    (section: number, index: number): void => {
      const card = view[section]?.cards[index];
      if (card !== undefined) activateCard(card);
    },
    [activateCard, view],
  );

  const back = useCallback((): void => {
    if (!tvSearch.active) return;
    tvSearch.clear();
    /*
     * The term is cleared and the caret goes back to the field that owns it (run
     * anime-tracker-ui-v4): the press happened on the wall, but the viewer was searching, and
     * leaving the browser focus on a card made the first Escape look like it had closed the
     * search instead of emptying it.
     */
    focusTvSearchField();
  }, [tvSearch]);

  return { activateAt, back };
}
