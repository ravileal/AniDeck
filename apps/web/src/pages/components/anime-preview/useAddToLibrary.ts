import { useCallback, useState } from 'react';
import { toApiError } from '../../../api/client';
import type { ApiError } from '../../../api/client';
import { addAnimeToLibrary } from '../../../api/series';
import type { AddMode } from '../../../api/series';

/**
 * The one write of a preview: `POST /api/v1/series` with the mode the viewer picked (T42).
 *
 * The mode is always in the body — the api never falls back to its "monitor + sweep the whole
 * backlog" default by accident. The hook owns the two states the screen paints (in flight, failed)
 * and reports the created series; where to go afterwards belongs to the screen.
 */

export interface AddToLibrary {
  /** `true` while the POST is on the wire: every add stop is disabled. */
  adding: boolean;
  /** The api's own error, kept until the next attempt. */
  addError: ApiError | null;
  add: (mode: AddMode) => void;
  clearError: () => void;
}

export function useAddToLibrary(
  anilistId: number,
  onAdded: (seriesId: number) => void,
): AddToLibrary {
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<ApiError | null>(null);

  const add = useCallback(
    (mode: AddMode): void => {
      if (adding) return;
      setAdding(true);
      setAddError(null);
      void addAnimeToLibrary(anilistId, mode).then(
        (created) => {
          setAdding(false);
          onAdded(created.id);
        },
        (reason: unknown) => {
          setAdding(false);
          setAddError(toApiError(reason));
        },
      );
    },
    [adding, anilistId, onAdded],
  );

  const clearError = useCallback((): void => setAddError(null), []);

  return { adding, addError, add, clearError };
}
