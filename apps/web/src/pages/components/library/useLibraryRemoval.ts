import { useCallback, useState } from 'react';
import { toApiError } from '../../../api/client';
import { removeSeries } from '../../../api/series';
import type { SeriesDTO } from '../../../api/types';
import { removalToastDescription } from '../SeriesModeModal';

/**
 * The card menu's removal flow (T44, T49), as the page's own state.
 *
 * The page owns the dialog, the write and the toast; the card only says which series the user
 * picked. `deleteFiles` comes from the dialog's two-item choice and is passed through untranslated,
 * so "and the files" is always the user's sentence, never a default. The answer's `deletedFiles` is
 * what the toast names (T49): the removal reports the files it actually took off the disk instead
 * of hiding them behind "arquivos apagados".
 *
 * The row leaves the grid **before** the next read: the DELETE already happened, and a grid that
 * keeps a removed series until the api answers again is the one thing the user would call broken.
 */

/** What the removal needs from the page: where the row goes, what to re-read, how to say it. */
export interface RemovalPage {
  /** Drops the row from the grid now; the reload reconciles the rest of the list. */
  onRemoved: (seriesId: number) => void;
  /** Re-reads the library once the write settled. */
  onSettled: () => void;
  /** The page's toast. */
  showToast: (toast: { title: string; description: string; tone: 'success' }) => void;
}

export interface LibraryRemoval {
  /** The series the dialog is asking about; `null` keeps it closed. */
  target: SeriesDTO | null;
  /** The DELETE has not settled: the dialog's buttons wait. */
  busy: boolean;
  /** The api's own sentence for a failed removal. */
  error: string | null;
  open: (target: SeriesDTO) => void;
  close: () => void;
  confirm: (deleteFiles: boolean) => void;
}

export function useLibraryRemoval({
  onRemoved,
  onSettled,
  showToast,
}: RemovalPage): LibraryRemoval {
  const [target, setTarget] = useState<SeriesDTO | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = useCallback((next: SeriesDTO): void => {
    setError(null);
    setTarget(next);
  }, []);

  const close = useCallback((): void => {
    setTarget(null);
    setError(null);
  }, []);

  const closeIfIdle = useCallback((): void => {
    // A removal in flight keeps its dialog: closing it would hide the outcome.
    if (!busy) close();
  }, [busy, close]);

  const confirm = useCallback(
    (deleteFiles: boolean): void => {
      if (target === null || busy) return;
      setBusy(true);
      setError(null);
      void removeSeries(target.id, { deleteFiles }).then(
        (result) => {
          setBusy(false);
          setTarget(null);
          onRemoved(target.id);
          showToast({
            title: 'Série removida',
            description: removalToastDescription(
              target.titleRomaji,
              deleteFiles,
              result.deletedFiles,
            ),
            tone: 'success',
          });
          onSettled();
        },
        (reason: unknown) => {
          setBusy(false);
          setError(toApiError(reason).message);
        },
      );
    },
    [busy, onRemoved, onSettled, showToast, target],
  );

  return { target, busy, error, open, close: closeIfIdle, confirm };
}
