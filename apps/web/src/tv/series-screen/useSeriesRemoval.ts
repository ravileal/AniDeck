import { useCallback, useRef, useState } from 'react';
import type { MutableRefObject, RefObject } from 'react';
import type { NavigateFunction } from 'react-router-dom';
import { toApiError } from '../../api/client';
import { awaitEpisodeAction, confirmEpisodeRemoval } from '../../api/series';
import { useRemovalWindow } from '../../components/undo';
import type { RemovalNotice, RemovalWindow } from '../../components/undo';
import type { RowSubfocus } from '../episode/useRowSubfocus';
import type { EpisodeData } from '../episode/useEpisodeData';
import type { TvEpisodeRow } from '../episode/row';
import { removalNotice } from '../tvSeriesScreen';
import { deleteEpisodeFile } from '../tvSeriesApi';
import type { TvSeriesDetail } from '../tvSeriesApi';
import { useRowDeleteArm } from './useRowDeleteArm';
import { useRemoveSeries } from './useRemoveSeries';

/**
 * The removal the screen owns (T44/T54/T64/T67/T70/T74): one episode's file, and the series itself.
 *
 * It is one long-running state and it used to be nine `useState`/`useRef` calls inside the screen,
 * written together by hand at every path: the armed trash, the write in flight, the proof, the read
 * that paints the answer and the undo window all wear the same key, so the card never leaves its
 * place, the trash keeps the ring, and `Baixar` comes back in the very commit that ends the window.
 * The two refs are the seam: a callback that runs after the rows may have changed reads the key
 * from here instead of from a render that no longer exists. The armed window (`useDeleteArm`) and
 * the series' own verb (`useRemoveSeries`) have their own modules.
 */

/** What the removal needs from the screen: the series, the season's data and the two messages. */
export interface SeriesRemovalOptions {
  seriesId: number;
  /** `true` while the screen is mounted; a continuation after unmount writes nothing. */
  alive: RefObject<boolean>;
  navigate: NavigateFunction;
  /** Re-reads the season (the rows the undo restores and the one a second removal re-reads). */
  reload: () => void;
  /** The same read, answered: the answer a removal waits for before it ends (T67). */
  refreshDetail: () => Promise<TvSeriesDetail | null>;
  /** Forgets one episode's answer, because the removal just changed it. */
  invalidate: (episodeId: number | null) => void;
  /** The answer the screen holds for one episode, identity included. */
  playbackOf: EpisodeData['playbackOf'];
  /** Ends the "assistir enquanto baixa" wait: a removal owns the row from now on. */
  stopPolling: () => void;
  /** The row's own sentence, for a failure of a write. */
  setPending: (state: { key: string; phase: 'error'; message: string } | null) => void;
  setNotice: (value: string | null) => void;
  /** Drops both messages in one commit, before a write speaks for itself. */
  clearMessages: () => void;
  /** The sub-focus the trash enters; the ref is written by the screen's ring. */
  subfocusRef: RefObject<RowSubfocus | null>;
  /** The removal key, shared with the actions that must not write over a removal (T67). */
  removingRef: MutableRefObject<string | null>;
  /** The undo key, shared with the same guards (T68). */
  noticeKeyRef: MutableRefObject<string | null>;
}

/** The removal's own state, as the screen paints and presses it. */
export interface SeriesRemoval {
  /**
   * The removal notice: its key keeps the row's removal mark. The sofa paints no toast (T85), so
   * this window is the row's own exit and nothing else.
   */
  notice: RemovalWindow;
  /** The row whose trash is armed (first OK), or `null`. */
  armedDelete: string | null;
  /** The row whose file is being deleted right now, or `null`. */
  removingDelete: string | null;
  /** The row the removal owns — the write in flight or the undo window — or `null`. */
  removalKey: string | null;
  /** The row whose removal notice is up, or `null`. */
  noticeKey: string | null;
  /** The removal key, readable from a callback that runs after the rows changed. */
  removingRef: MutableRefObject<string | null>;
  /** The undo key, readable from the same place. */
  noticeKeyRef: MutableRefObject<string | null>;
  /** Drops the armed window: the timeout, any other press, and leaving the action. */
  disarmDelete: () => void;
  /** The first OK on a trash: nothing is written, the button turns into the question. */
  armDelete: (row: TvEpisodeRow) => void;
  /** The second OK: the write, the proof, the read that paints the answer, then the undo window. */
  deleteRow: (row: TvEpisodeRow) => Promise<void>;
  /** `Remover da biblioteca`: the series' own destructive verb, then the shelf. */
  removeSeriesNow: () => Promise<void>;
  /** `true` while the series' own removal is in flight (the button says `Removendo…`). */
  removingSeries: boolean;
}

export function useSeriesRemoval(options: SeriesRemovalOptions): SeriesRemoval {
  const {
    seriesId,
    alive,
    navigate,
    reload,
    refreshDetail,
    invalidate,
    playbackOf,
    stopPolling,
    setPending,
    setNotice,
    clearMessages,
    subfocusRef,
    removingRef,
    noticeKeyRef,
  } = options;

  /** The row whose file is being deleted right now (T64): write, proof and the read that paints. */
  const [removingDelete, setRemovingDelete] = useState<string | null>(null);
  /** The row that just lost its file, kept for the undo: `Desfazer` is a download. */
  const removed = useRef<TvEpisodeRow | null>(null);

  /**
   * The removal notice (T54/T70/T85): opened *after* the DELETE, closed by its own 5 s. It offers
   * no press: a file that left the disk does not come back, and the sofa shows no toast at all.
   */
  const notice = useRemovalWindow({
    onExpire: (expired: RemovalNotice): void => {
      if (removed.current?.key === expired.key) removed.current = null;
      if (!alive.current) return;
      // The notice ran out: the file is gone and the api is the one that says so. The row comes
      // back as "pronto para baixar", not as the downloaded copy the viewer just deleted.
      reload();
    },
  });

  /**
   * T70: **one** removal, one key, no gaps — the write owns the first half, the notice the second,
   * and they are joined here so the screen can never hold two disagreeing flags.
   */
  const noticeKey = notice.notice?.key ?? null;
  const removalKey = removingDelete ?? noticeKey;
  removingRef.current = removalKey;
  noticeKeyRef.current = noticeKey;

  const { armedDelete, disarmDelete, armDelete } = useRowDeleteArm({
    removingDelete,
    subfocusRef,
    clearMessages,
  });
  const { removingSeries, removeSeriesNow } = useRemoveSeries({
    seriesId,
    alive,
    navigate,
    notice,
    clearMessages,
    setNotice,
  });

  /**
   * `Excluir` (T44, two stages since T64): the second OK deletes the file.
   *
   * The grammar: the first OK asks on the control; the second deletes and the still does not move;
   * the card leaves only when `confirmEpisodeRemoval` says the removal is over, and — T67 — only
   * when the screen's own read paints the answer (`awaitEpisodeAction`). T70: the undo window then
   * takes the removal over in the same commit, so `Baixar` returns exactly when the window closes.
   */
  const deleteRow = useCallback(
    async (row: TvEpisodeRow): Promise<void> => {
      if (row.episodeId === null || !row.hasFile) {
        // A stale control must not leave its question armed or its row busy: say why instead.
        disarmDelete();
        setPending({
          key: row.key,
          phase: 'error',
          message: 'Nada foi excluído: este episódio não tem arquivo no disco.',
        });
        return;
      }
      if (removingDelete !== null) {
        // The other row's write is still in flight; only this press is refused.
        disarmDelete();
        setPending({
          key: row.key,
          phase: 'error',
          message: 'Nada foi excluído: já existe uma remoção em andamento.',
        });
        return;
      }
      if (armedDelete !== row.key) {
        armDelete(row);
        return;
      }

      const episodeId: number = row.episodeId;
      disarmDelete();
      subfocusRef.current?.enter(row.key, 'delete');
      setRemovingDelete(row.key);
      stopPolling();
      clearMessages();
      if (notice.notice !== null) void reload();

      const system = {
        deleteDownloadedFile: () => deleteEpisodeFile(seriesId, row.season, row.number),
        confirmRemoval: () =>
          confirmEpisodeRemoval({ seriesId, season: row.season, number: row.number, episodeId }),
        refreshAfterRemoval: () =>
          awaitEpisodeAction(refreshDetail, {
            season: row.season,
            number: row.number,
            playbackFor: (episode) => playbackOf(episode),
          }),
      };

      try {
        await system.deleteDownloadedFile();
        if (!alive.current) return;
        const proof = await system.confirmRemoval();
        if (!alive.current) return;
        if (!proof.removed) {
          // The file is still on the disk: the card must be painted from a fresh read, not from the
          // answer the screen held when the DELETE started. The notice explains, it does not repair.
          invalidate(episodeId);
          setRemovingDelete(null);
          disarmDelete();
          setNotice(removalNotice(proof.reason));
          reload();
          return;
        }
        invalidate(episodeId);
        const settlement = await system.refreshAfterRemoval();
        if (!alive.current) return;
        if (settlement.action === null) {
          // The cached answer is already gone (the invalidate above); the season still has to be
          // read again, otherwise the card keeps the file the DELETE never really removed.
          setRemovingDelete(null);
          disarmDelete();
          setNotice(removalNotice(settlement.reason ?? 'unanswered'));
          reload();
          return;
        }
        setRemovingDelete(null);
        removed.current = row;
        notice.open({
          key: row.key,
          label: `${row.code} · ${row.title}`,
          detail: 'Arquivo excluído do disco. O episódio está pronto para baixar de novo.',
        });
      } catch (reason: unknown) {
        if (!alive.current) return;
        setRemovingDelete(null);
        notice.close();
        removed.current = null;
        setPending({
          key: row.key,
          phase: 'error',
          message: `não foi possível excluir: ${toApiError(reason).message}`,
        });
      }
    },
    [
      alive,
      armDelete,
      armedDelete,
      clearMessages,
      disarmDelete,
      invalidate,
      playbackOf,
      refreshDetail,
      reload,
      removingDelete,
      seriesId,
      setNotice,
      setPending,
      notice,
      stopPolling,
      subfocusRef,
    ],
  );

  return {
    notice,
    armedDelete,
    removingDelete,
    removalKey,
    noticeKey,
    removingRef,
    noticeKeyRef,
    disarmDelete,
    armDelete,
    deleteRow,
    removeSeriesNow,
    removingSeries,
  };
}
