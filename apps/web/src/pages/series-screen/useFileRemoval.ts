import { useCallback, useRef, useState } from 'react';
import { useToast } from '@ravileal/ui';
import type { Dispatch, SetStateAction } from 'react';
import { toApiError } from '../../api/client';
import {
  awaitEpisodeAction,
  confirmEpisodeRemoval,
  deleteEpisodeFile,
  // The undo of a file delete downloads the episode again (T54); the local name says so.
  downloadEpisode as downloadEpisodeAgain,
} from '../../api/series';
import type { EpisodeDTO, SeriesDetailDTO } from '../../api/types';
import { useUndoWindow } from '../../components/undo';
import type { UndoWindow } from '../../components/undo';
import { removalFailedNotice, removalUnsettledNotice } from './removalCopy';
import { episodeCode, rowKey } from './rows';

/**
 * `Excluir` on a row's file (T44, two clicks since T64), and the undo window that follows it.
 *
 * The second click sends the `DELETE` and then asks the api whether the removal really finished
 * (`confirmEpisodeRemoval`: file, progress and player session). T67: the proof is not enough to let
 * the row answer again — the verbs are drawn from the season read, so the row keeps its ring until
 * that read has landed with the episode coherently actionable (`awaitEpisodeAction`). Only then
 * does the undo window open and the row leave; a removal the api does not confirm, or a read that
 * never lands, keeps the row where it is with the reason in the toast.
 */
export interface FileRemoval {
  /** `season:number` of the row whose file is being deleted right now (T64). */
  removingKey: string | null;
  /** The row's `Excluir`: it must already be armed, so the `DELETE` is the second click. */
  deleteFile: (row: EpisodeDTO) => void;
  /** The undo window of the file that just left (T54). */
  undo: UndoWindow;
}

export interface FileRemovalOptions {
  series: SeriesDetailDTO | null;
  setSeries: Dispatch<SetStateAction<SeriesDetailDTO | null>>;
  reload: () => void;
  /** The answered re-read `awaitEpisodeAction` settles against (T67). */
  refresh: () => Promise<SeriesDetailDTO | null>;
  toast: ReturnType<typeof useToast>;
  /** Drops the armed window: the removal that started is the decision. */
  disarm: () => void;
  /** The screen's busy mark, shared with the row verbs. */
  begin: (row: EpisodeDTO) => void;
  end: () => void;
}

export function useFileRemoval({
  series,
  setSeries,
  reload,
  refresh,
  toast,
  disarm,
  begin,
  end,
}: FileRemovalOptions): FileRemoval {
  /** `season:number` of the row whose file is being deleted right now (T64). */
  const [removingKey, setRemovingKey] = useState<string | null>(null);
  /**
   * The row whose file just left, kept for the undo: `Desfazer` downloads the episode again, so it
   * needs the season, the number and the title the toast only carries as a sentence (T54).
   */
  const removedRow = useRef<EpisodeDTO | null>(null);

  /*
   * The shared undo window (T54), the same one the television uses.
   *
   * The file is already gone when this opens — the `DELETE` ran on the press — so the toast only
   * ever says what it can honestly restore: the bytes are not coming back from the disk, and undoing
   * means downloading the episode again, which is exactly what the button does.
   */
  const undo = useUndoWindow({
    onUndo: async (notice): Promise<void> => {
      const row =
        removedRow.current !== null && rowKey(removedRow.current) === notice.key
          ? removedRow.current
          : null;
      if (row === null || series === null)
        throw new Error('este episódio não está mais na temporada');
      const outcome = await downloadEpisodeAgain(series.id, row.season, row.number);
      if (!outcome.ok) throw new Error(outcome.error.message);
      removedRow.current = null;
      reload();
      toast.showToast({ title: 'Baixando de novo', description: notice.label, tone: 'success' });
    },
    onExpire: (notice): void => {
      if (removedRow.current !== null && rowKey(removedRow.current) === notice.key) {
        removedRow.current = null;
      }
      // No undo: the api is asked again, and the row comes back as "pronto para baixar".
      reload();
    },
  });

  const deleteFile = useCallback(
    (row: EpisodeDTO): void => {
      if (series === null || removingKey !== null) return;
      const key = rowKey(row);
      disarm();
      const code = episodeCode(row, series.format === 'MOVIE');
      const episodeTitle = (row.title ?? '').trim();
      // A second removal inside the open window: the earlier row must not come back as "downloaded"
      // when its mark is replaced, so the api is asked again first (T54).
      if (undo.notice !== null) void reload();
      begin(row);
      setRemovingKey(key);
      removedRow.current = row;

      /** Ends the ring and the busy mark; the removed row stays for the undo window that opens next. */
      const stop = (): void => {
        setRemovingKey(null);
        end();
      };

      /** Ends the row's state *and* forgets it: nothing left to undo when the removal failed. */
      const giveUp = (): void => {
        stop();
        removedRow.current = null;
      };

      void (async (): Promise<void> => {
        try {
          await deleteEpisodeFile(series.id, row.season, row.number);
          const proof = await confirmEpisodeRemoval({
            seriesId: series.id,
            season: row.season,
            number: row.number,
            episodeId: row.id,
          });
          if (!proof.removed) {
            giveUp();
            toast.showToast(removalFailedNotice(proof.reason));
            return;
          }

          // T67: the ring lasts until the read that feeds the row answers for the episode.
          const settlement = await awaitEpisodeAction(refresh, {
            season: row.season,
            number: row.number,
            // The row's own verbs come from the season read, so a file that is still reported is not
            // playable here, whatever the player cached before the delete.
            playbackFor: () => null,
          });

          if (settlement.action === null) {
            giveUp();
            toast.showToast(removalUnsettledNotice(settlement.reason));
            return;
          }

          // The read is already in hand: painting it in this same commit is what keeps the row from
          // appearing actionable one render before its data does.
          if (settlement.detail !== null) setSeries(settlement.detail);
          stop();
          undo.open({
            key,
            label: `${code} · ${episodeTitle === '' ? series.titleRomaji : episodeTitle}`,
            detail: 'o arquivo não volta do disco; desfazer baixa o episódio de novo',
          });
        } catch (reason: unknown) {
          giveUp();
          toast.showToast({
            title: 'Não foi possível excluir o arquivo',
            description: toApiError(reason).message,
            tone: 'danger',
          });
        }
      })();
    },
    [begin, disarm, end, refresh, reload, removingKey, series, setSeries, toast, undo],
  );

  return { removingKey, deleteFile, undo };
}
