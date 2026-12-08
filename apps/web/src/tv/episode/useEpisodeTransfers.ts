import { useCallback, useEffect, useRef, useState } from 'react';
import { isStale, indexProgress, openQueueStream } from '../../api/queueStream';
import { transferForEpisode } from '../../api/transferJoin';
import type { TransferVerdict } from '../../api/transfer';
import type { QueueItemDTO, QueueState, TorrentProgressDTO } from '../../api/types';
import { episodeKey } from '../seriesNavigation';
import type { TvEpisode } from '../tvSeriesApi';

/**
 * What the download client really says about every in-flight episode on the screen.
 *
 * Two facts are needed and both are already on the wire (T64): the `queue` frame names the rows
 * (and, through `source.infoHash`, the torrent each one is), and the `download.progress` sample
 * carries Transmission's percent, `rateDownload` and `leftBytes`. `transferForEpisode` owns the
 * join; this hook only keeps the last frame of each kind and re-judges on every arrival.
 *
 * The stream opens only while something can be downloading: a series screen with nothing in flight
 * costs no connection. `clientKnown` is the stream's own freshness — a live hub whose last sample is
 * fresh answers with the client's whole torrent list, so a torrent missing from it proves absence;
 * a dead hub or an old sample proves nothing and the verdict stays `undetermined`.
 *
 * It is a *paint and wording* concern: a row without a sample reads "sem confirmação", never
 * "Baixando" — the state alone never proves a transfer.
 */

type VerdictMap = ReadonlyMap<string, TransferVerdict>;

const NONE: VerdictMap = new Map();

/** Rows after which the queue will not move again by itself (plus the import_failed reason). */
const TERMINAL_STATES: ReadonlySet<QueueState> = new Set<QueueState>([
  'imported',
  'failed',
  'cancelled',
  'swapped',
]);

/** The terminal transitions a frame asks the caller to re-read the season for, deduped by key. */
export const terminalKeysOf = (
  items: readonly QueueItemDTO[],
  seriesId: number,
  episodes: readonly TvEpisode[],
): string[] => {
  const seasonKeys = new Set(episodes.map((episode) => `${episode.season}:${episode.number}`));
  const keys: string[] = [];
  for (const row of items) {
    if (row.series?.id !== seriesId || !Array.isArray(row.episodes)) continue;
    const covered = row.episodes.filter((number) => seasonKeys.has(`${row.season}:${number}`));
    if (covered.length === 0) continue;
    const hasFile =
      Array.isArray(row.files) &&
      row.files.some((file) => file.episode !== null && covered.includes(file.episode));
    if (!hasFile && !TERMINAL_STATES.has(row.state)) continue;
    keys.push(`${row.id}|${row.state}|${hasFile ? 'file' : 'no-file'}`);
  }
  return keys;
};

export function useEpisodeTransfers(
  seriesId: number,
  episodes: readonly TvEpisode[],
  enabled: boolean,
  /** Called once per terminal transition observed on a row covering this season. */
  onTerminal?: () => void,
): VerdictMap {
  const [verdicts, setVerdicts] = useState<VerdictMap>(NONE);

  // The latest frame of each kind, and the latest episodes: a frame only carries one half of the join.
  const episodesRef = useRef<readonly TvEpisode[]>(episodes);
  episodesRef.current = episodes;
  const queueRef = useRef<readonly QueueItemDTO[]>([]);
  const torrentsRef = useRef<ReadonlyMap<string, TorrentProgressDTO>>(new Map());
  const sampledAtRef = useRef<string | null>(null);
  const hubLiveRef = useRef(false);
  // `event: queue` frames arrive in order on the wire but not necessarily in revision order: a late
  // frame describes the past and must never replace a newer verdict (api/queueStream.ts:34-37).
  const revisionRef = useRef<number | null>(null);
  /** One re-read per id+state+file transition, never one per frame (spec 10, item 1). */
  const seenTransitionsRef = useRef<ReadonlySet<string>>(new Set());
  const onTerminalRef = useRef(onTerminal);
  onTerminalRef.current = onTerminal;

  const recompute = useCallback(
    (alive: () => boolean): void => {
      const clientKnown = hubLiveRef.current && !isStale(sampledAtRef.current);
      const next = new Map<string, TransferVerdict>();
      for (const episode of episodesRef.current) {
        const verdict = transferForEpisode(
          queueRef.current,
          torrentsRef.current,
          { seriesId, season: episode.season, number: episode.number },
          clientKnown,
        );
        if (verdict !== null) next.set(episodeKey(episode), verdict);
      }
      if (!alive()) return;
      setVerdicts((current) =>
        current.size === next.size &&
        [...next].every(([key, value]) => {
          const previous = current.get(key);
          return (
            previous !== undefined &&
            previous.kind === value.kind &&
            previous.percent === value.percent
          );
        })
          ? current
          : next,
      );
    },
    [seriesId],
  );

  useEffect(() => {
    if (!enabled) {
      queueRef.current = [];
      torrentsRef.current = new Map();
      sampledAtRef.current = null;
      hubLiveRef.current = false;
      revisionRef.current = null;
      setVerdicts(NONE);
      return;
    }

    let mounted = true;
    const alive = (): boolean => mounted;
    const close = openQueueStream({
      onQueue: (snapshot) => {
        if (!mounted) return;
        if (revisionRef.current !== null && snapshot.revision <= revisionRef.current) return;
        revisionRef.current = snapshot.revision;
        queueRef.current = snapshot.items;
        recompute(alive);
        // The season is re-read once when the import lands — no page event, no per-frame poll. The
        // set survives the stream's close so a re-subscription cannot ask the same answer twice.
        for (const key of terminalKeysOf(snapshot.items, seriesId, episodesRef.current)) {
          if (seenTransitionsRef.current.has(key)) continue;
          seenTransitionsRef.current = new Set([...seenTransitionsRef.current, key]);
          onTerminalRef.current?.();
        }
      },
      onProgress: (envelope) => {
        if (!mounted) return;
        torrentsRef.current = indexProgress(envelope.payload.torrents);
        sampledAtRef.current = envelope.payload.sampledAt;
        recompute(alive);
      },
      onState: (state) => {
        if (!mounted) return;
        hubLiveRef.current = state === 'live';
        recompute(alive);
      },
    });

    return () => {
      mounted = false;
      close();
    };
  }, [enabled, recompute, seriesId]);

  // A row that starts downloading after the subscription is up has no frame of its own yet.
  useEffect(() => {
    if (enabled) recompute(() => true);
  }, [enabled, recompute, episodes]);

  return verdicts;
}
