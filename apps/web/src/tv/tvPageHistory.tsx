import { createContext, useCallback, useContext, useEffect, useRef } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * The session's page history (S57): every TV page the viewer actually visited, in access order,
 * so Voltar unwinds the visit stack instead of landing on fixed destinations.
 *
 * ## Why an internal stack, not the History API
 *
 * The router owns the browser history, and the remote's Voltar does not arrive as a browser
 * gesture: it is a keydown each screen already translates (`461`/`Escape`/UI button) into its
 * own leave verb. `popstate` would fight the router's `replace` semantics (the player is
 * deliberately not a stop in the walk back), and a deep link has no browser entry to pop to.
 * An internal stack mirrors the session-state precedent of `tvSearchReturn`: one owner records
 * the visits, the leave verbs only consume them.
 *
 * ## Overlay is not a page
 *
 * The search field lives *on* the `/tv` page: its back closes the field (S54/S56) and never
 * reaches this stack, and the shelf clears a standing query before asking here. Only an actual
 * route change is recorded — `pathname+search`, so `?tv=1` travels with the page it belongs to.
 * Desktop routes are not recorded: the stack is the TV mode's own session.
 *
 * The default context is the fixed-destination behavior screens always had (pop to the
 * caller's fallback, or nowhere), so a screen rendered bare — most unit tests — behaves
 * exactly as before this stack existed.
 */
export interface TvPageHistory {
  /**
   * Pop the current page and return the previous visited page, or `fallback` when the stack
   * holds only the current page (a deep link). Idempotent before the navigation lands: a
   * second press returns the same target instead of popping the target too.
   */
  popReturn: (fallback: string) => string;
  /** Like `popReturn` with no fallback: the previous visited page, or `null` to stay. */
  popPrevious: () => string | null;
}

const TvPageHistoryContext = createContext<TvPageHistory>({
  popReturn: (fallback: string): string => fallback,
  popPrevious: (): null => null,
});

/** The visit stack; the fixed-destination behavior when no provider is mounted. */
export function useTvPageHistory(): TvPageHistory {
  return useContext(TvPageHistoryContext);
}

/**
 * Records every `/tv` location change in visit order, above the routes. A back navigation
 * lands on the new stack top, so the recording effect sees a consecutive duplicate and does
 * not push it again — the pop and the landing stay one entry, never two.
 */
export function TvPageHistoryProvider({ children }: { children: ReactNode }): ReactElement {
  const { pathname, search } = useLocation();
  const here = `${pathname}${search}`;
  const stack = useRef<string[]>([]);
  const current = useRef<string>('');

  useEffect(() => {
    if (!pathname.startsWith('/tv')) return;
    current.current = here;
    const pages = stack.current;
    if (pages[pages.length - 1] !== here) pages.push(here);
  }, [here, pathname]);

  const popPrevious = useCallback((): string | null => {
    const pages = stack.current;
    /* Only the page the viewer is on may be popped; anything else was already consumed. */
    if (pages[pages.length - 1] === current.current) pages.pop();
    return pages[pages.length - 1] ?? null;
  }, []);

  const popReturn = useCallback(
    (fallback: string): string => popPrevious() ?? fallback,
    [popPrevious],
  );

  return (
    <TvPageHistoryContext.Provider value={{ popReturn, popPrevious }}>
      {children}
    </TvPageHistoryContext.Provider>
  );
}
