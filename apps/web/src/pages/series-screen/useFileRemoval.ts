import { useCallback, useRef, useState } from 'react';
import { useToast } from '@ravileal/ui';
import type { Dispatch, SetStateAction } from 'react';
import { toApiError } from '../../api/client';
import { awaitEpisodeAction, confirmEpisodeRemoval, deleteEpisodeFile } from '../../api/series';
import type { EpisodeDTO, SeriesDetailDTO } from '../../api/types';
import { useRemovalWindow } from '../../components/undo';
import type { RemovalWindow } from '../../components/undo';
import { removalFailedNotice, removalUnsettledNotice } from './removalCopy';
import { episodeCode, rowKey } from './rows';

/**
 * `Excluir` on a row's file (T44, two clicks since T64), and the notice that follows it.
 *
 * The second click sends the `DELETE` and then asks the api whether the removal really finished
 * (`confirmEpisodeRemoval`: file, progress and player session). T67: the proof is not enough to let
 * the row answer again — the verbs are drawn from the season read, so the row keeps its ring until
 * that read has landed with the episode coherently actionable (`awaitEpisodeAction`). Only then
 * does the notice open and the row leave; a removal the api does not confirm, or a read that never
 * lands, keeps the row where it is with the reason in the toast.
 *
 * T85: the notice tells, and nothing else. There is no undo in it — the file does not come back
 * from the disk — so this hook writes, proves, and says what left.
 */
export interface FileRemoval {
  /** `season:number` of the row whose file is being deleted right now (T64). */
  removingKey: string | null;
  /** The row's `Excluir`: it must already be armed, so the `DELETE` is the second click. */
  deleteFile: (row: EpisodeDTO) => void;
  /** The notice of the file that just left (T54/T85). */
  notice: RemovalWindow;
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
   * The row whose file just left, kept until the notice closes: its key is what tells the reload
   * whether the notice that expired belongs to the row on screen (T54).
   */
  const removedRow = useRef<EpisodeDTO | null>(null);

  /*
   * The shared removal notice (T54, T85), the same one the television's row uses.
   *
   * The file is already gone when this opens — the `DELETE` ran on the press — and the notice says
   * so in one line: the bytes are off the disk and the episode is downloadable again. No button:
   * undoing would have to re-download the episode, which is a new download, not an undo.
   */
  const notice = useRemovalWindow({
    onExpire: (expired): void => {
      if (removedRow.current !== null && rowKey(removedRow.current) === expired.key) {
        removedRow.current = null;
      }
      // The notice ran out: the api is asked again, and the row comes back as "pronto para baixar".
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
      if (notice.notice !== null) void reload();
      begin(row);
      setRemovingKey(key);
      removedRow.current = row;

      /** Ends the ring and the busy mark; the removed row stays for the notice that opens next. */
      const stop = (): void => {
        setRemovingKey(null);
        end();
      };

      /** Ends the row's state *and* forgets it: nothing left to say when the removal failed. */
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
          notice.open({
            key,
            label: `${code} · ${episodeTitle === '' ? series.titleRomaji : episodeTitle}`,
            detail: 'Arquivo excluído do disco. O episódio está pronto para baixar de novo.',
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
    [begin, disarm, end, notice, refresh, reload, removingKey, series, setSeries, toast],
  );

  return { removingKey, deleteFile, notice };
}
