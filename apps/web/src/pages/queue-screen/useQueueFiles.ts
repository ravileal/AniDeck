import { useCallback, useEffect, useState } from 'react';
import { useToast } from '@ravileal/ui';
import { toApiError } from '../../api/client';
import { fetchQueueFiles, selectQueueFiles } from '../../api/queue';
import { markedFilesLabel } from './queueFilesCopy';
import type { QueueItemDTO, TorrentFileDTO } from '../../api/types';

/**
 * The pack-file modal's own reads and writes (T9.20): the live file list of the row whose modal is
 * open, the wanted set, and the one `POST` that publishes the selection.
 *
 * The `GET` can answer with zero files before Transmission has the metadata, so "loading" and
 * "empty" stay distinct states here — the modal prints one or the other, never a blank list.
 */

type Toast = ReturnType<typeof useToast>;

export interface QueueFilesResult {
  /** The row whose modal is open; `null` closes it. */
  target: QueueItemDTO | null;
  /** The torrent's files; `null` while the read is in flight (or before it starts). */
  files: TorrentFileDTO[] | null;
  loading: boolean;
  error: string | null;
  /** The indexes the user kept checked. */
  wanted: ReadonlySet<number>;
  applying: boolean;
  open: (item: QueueItemDTO) => void;
  close: () => void;
  toggle: (index: number, checked: boolean) => void;
  apply: () => void;
}

const wantedOf = (list: TorrentFileDTO[]): ReadonlySet<number> =>
  new Set(list.filter((file) => file.wanted).map((file) => file.index));
export function useQueueFiles(toast: Toast): QueueFilesResult {
  const [target, setTarget] = useState<QueueItemDTO | null>(null);
  const [files, setFiles] = useState<TorrentFileDTO[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wanted, setWanted] = useState<ReadonlySet<number>>(new Set());
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    if (target === null) {
      setFiles(null);
      setError(null);
      setLoading(false);
      setWanted(new Set());
      return;
    }

    let active = true;
    const controller = new AbortController();
    setFiles(null);
    setError(null);
    setLoading(true);
    setWanted(new Set());

    void fetchQueueFiles(target.id, { signal: controller.signal }).then(
      (list) => {
        if (!active) return;
        setFiles(list);
        setWanted(wantedOf(list));
        setLoading(false);
      },
      (reason: unknown) => {
        if (!active || controller.signal.aborted) return;
        setError(toApiError(reason).message);
        setLoading(false);
      },
    );

    return () => {
      active = false;
      controller.abort();
    };
  }, [target]);

  const open = useCallback((item: QueueItemDTO): void => setTarget(item), []);
  const close = useCallback((): void => setTarget(null), []);

  const toggle = useCallback((index: number, checked: boolean): void => {
    setWanted((current) => {
      const next = new Set(current);
      if (checked) next.add(index);
      else next.delete(index);
      return next;
    });
  }, []);

  /** Publish the selection; the api answers 202 and the executor applies it in Transmission. */
  const apply = useCallback((): void => {
    if (target === null || applying) return;
    const selection = [...wanted].sort((left, right) => left - right);
    if (selection.length === 0) return;

    setApplying(true);
    void selectQueueFiles(target.id, selection).then(
      (result) => {
        setApplying(false);
        setTarget(null);
        toast.showToast({
          title: 'Seleção enviada',
          description: markedFilesLabel(result.files.length),
          tone: 'info',
        });
      },
      (reason: unknown) => {
        setApplying(false);
        setTarget(null);
        toast.showToast({
          title: 'Não foi possível aplicar a seleção',
          description: toApiError(reason).message,
          tone: 'danger',
        });
      },
    );
  }, [applying, target, toast, wanted]);

  return { target, files, loading, error, wanted, applying, open, close, toggle, apply };
}
