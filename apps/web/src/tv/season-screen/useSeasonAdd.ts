import { useCallback, useMemo, useState } from 'react';
import { toApiError } from '../../api/client';
import { addAnimeToLibrary } from '../../api/series';
import type { AnimeMetadataDTO } from '../../api/types';

/** Everything the wall's «Adicionar» verb needs, in one place. */
export interface SeasonAddApi {
  /** The entry whose write is in flight, or `null`. */
  adding: number | null;
  /** The message of the last failed write, or `null`. */
  addError: string | null;
  /** The tile whose action the ring stepped into; `null` while it is on the poster. */
  inAdd: number | null;
  setInAdd: (index: number | null) => void;
  /** `true` when the entry at `index` can still be added (not tracked, not added in this visit). */
  canAdd: (index: number) => boolean;
  /** `true` when the entry is in the library already — the tracker's, or added in this visit. */
  isOwned: (anilistId: number) => boolean;
  /** The write: one at a time, and the tile's own line while it runs. */
  add: (anime: AnimeMetadataDTO) => void;
}

/**
 * The one verb that does not fit a grid — «Adicionar», which belongs *inside* one tile (T40 §4).
 *
 * The screen reaches it the way the series screen reaches `Baixar`: `→` at the right end of a line
 * enters the action of the tile the ring is on, `←` puts the ring back on the poster, and Enter
 * there adds. The write is the desktop's (`addAnimeToLibrary`, mode `future`), and the two sets
 * that answer "is this mine already" are the library read and the adds made since the screen
 * opened.
 */
export function useSeasonAdd(input: {
  visible: readonly AnimeMetadataDTO[];
  /** AniList ids the library already tracks. */
  tracked: ReadonlySet<number>;
}): SeasonAddApi {
  const { visible, tracked } = input;
  const [adding, setAdding] = useState<number | null>(null);
  const [added, setAdded] = useState<readonly number[]>([]);
  const [addError, setAddError] = useState<string | null>(null);
  const [inAdd, setInAdd] = useState<number | null>(null);

  const addedSet = useMemo(() => new Set(added), [added]);

  const isOwned = useCallback(
    (anilistId: number): boolean => tracked.has(anilistId) || addedSet.has(anilistId),
    [addedSet, tracked],
  );

  const canAdd = useCallback(
    (index: number): boolean => {
      const anime = visible[index];
      if (anime === undefined) return false;
      return !tracked.has(anime.anilistId) && !addedSet.has(anime.anilistId);
    },
    [addedSet, tracked, visible],
  );

  const add = useCallback(
    (anime: AnimeMetadataDTO): void => {
      if (adding !== null) return;
      setAdding(anime.anilistId);
      setAddError(null);
      void addAnimeToLibrary(anime.anilistId, 'future').then(
        () => {
          setAdding(null);
          setInAdd(null);
          setAdded((current) =>
            current.includes(anime.anilistId) ? current : [...current, anime.anilistId],
          );
        },
        (reason: unknown) => {
          setAdding(null);
          setAddError(toApiError(reason).message);
        },
      );
    },
    [adding],
  );

  return { adding, addError, inAdd, setInAdd, canAdd, isOwned, add };
}
