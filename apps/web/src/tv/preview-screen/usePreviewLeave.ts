import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { returnStateOf } from '../tvSearchReturn';
import { useTvPageHistory } from '../tvPageHistory';

/**
 * The preview's one way out (S57): the page visited before it — the shelf is the fallback, never
 * `history.back()` (a deep link has no history and the player is another document).
 *
 * The route keeps the query string (`?tv=1` is how a laptop stays in the 10-foot layout) and hands
 * the shelf the state it was opened with — the term of the search result the viewer came from, so
 * Voltar reopens that search instead of the default shelf. Its own module because the page is the
 * add flow and this is the way back: two concerns, and the page's statement budget is the ratchet's.
 */
export function usePreviewLeave(): () => void {
  const navigate = useNavigate();
  const { search, state } = useLocation();
  const history = useTvPageHistory();

  return useCallback((): void => {
    navigate(history.popReturn(`/tv${search}`), { state: returnStateOf(state) });
  }, [history, navigate, search, state]);
}
