import { useCallback, useEffect, useRef, useState } from 'react';
import { isStale, indexProgress, openQueueStream } from '../../api/queueStream';
import { transferForEpisode } from '../../api/transferJoin';
import type { TransferVerdict } from '../../api/transfer';
import type { QueueItemDTO, TorrentProgressDTO } from '../../api/types';
import { episodeKey } from '../seriesNavigation';
import type { TvEpisode } from '../tvSeriesApi';

type VerdictMap = ReadonlyMap<string, TransferVerdict>;
/** The last frame that proved a transfer (moving/stalled/arrived), kept past the terminal one (S36/S39). */
type RetainedTransfer = { readonly queueItemId: string; verdict: TransferVerdict };
const NONE: VerdictMap = new Map();
const TERMINAL_STATES = new Set(['imported', 'failed', 'cancelled', 'swapped']);
const ABANDONED_STATES = new Set(['failed', 'cancelled']);
const EVIDENCE_KINDS = new Set(['moving', 'stalled', 'arrived']);

const isEvidence = (verdict: TransferVerdict | null): boolean =>
  verdict !== null && EVIDENCE_KINDS.has(verdict.kind) && verdict.percent !== null;

const retainingRowOf = (episode: TvEpisode, rows: readonly QueueItemDTO[]): string | null => {
  const queueItemId = episode.download?.queueItemId ?? null;
  if (queueItemId === null || episode.hasFile === true) return null;
  const row = rows.find((item) => item.id === queueItemId);
  return row !== undefined && ABANDONED_STATES.has(row.state) ? null : queueItemId;
};
// Spec 36: keep the proof across the terminal frame that lands before the season is re-read.
const retainOutcome = (
  episode: TvEpisode,
  verdict: TransferVerdict | null,
  rows: readonly QueueItemDTO[],
  kept: RetainedTransfer | undefined,
): { keep: RetainedTransfer | null; verdict: TransferVerdict | null } => {
  const queueItemId = retainingRowOf(episode, rows);
  if (queueItemId === null) return { keep: null, verdict };
  if (verdict !== null && isEvidence(verdict)) return { keep: { queueItemId, verdict }, verdict };
  const settled = verdict === null || verdict.kind === 'settled';
  return settled && kept !== undefined && kept.queueItemId === queueItemId
    ? { keep: kept, verdict: kept.verdict }
    : { keep: null, verdict };
};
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
const sameVerdicts = (current: VerdictMap, next: VerdictMap): boolean =>
  current.size === next.size &&
  [...next].every(([key, value]) => {
    const previous = current.get(key);
    return previous?.kind === value.kind && previous.percent === value.percent;
  });
export function useEpisodeTransfers(
  seriesId: number,
  episodes: readonly TvEpisode[],
  enabled: boolean,
  /** Called once per terminal transition observed on a row covering this season. */
  onTerminal?: () => void,
): VerdictMap {
  const [verdicts, setVerdicts] = useState<VerdictMap>(NONE);
  const episodesRef = useRef<readonly TvEpisode[]>(episodes);
  const queueRef = useRef<readonly QueueItemDTO[]>([]);
  const torrentsRef = useRef<ReadonlyMap<string, TorrentProgressDTO>>(new Map());
  const sampledAtRef = useRef<string | null>(null);
  const hubLiveRef = useRef(false);
  // Frames arrive in order on the wire, not in revision order: a late one describes the past.
  const revisionRef = useRef<number | null>(null);
  const seenTransitionsRef = useRef<ReadonlySet<string>>(new Set());
  const retainedRef = useRef<ReadonlyMap<string, RetainedTransfer>>(new Map());
  const onTerminalRef = useRef(onTerminal);
  onTerminalRef.current = onTerminal;
  const recompute = useCallback(
    (alive: () => boolean): void => {
      const clientKnown = hubLiveRef.current && !isStale(sampledAtRef.current);
      const next = new Map<string, TransferVerdict>();
      const kept = new Map<string, RetainedTransfer>();
      for (const episode of episodesRef.current) {
        const key = episodeKey(episode);
        const judged = transferForEpisode(
          queueRef.current,
          torrentsRef.current,
          { seriesId, season: episode.season, number: episode.number },
          clientKnown,
        );
        const outcome = retainOutcome(
          episode,
          judged,
          queueRef.current,
          retainedRef.current.get(key),
        );
        if (outcome.keep !== null) kept.set(key, outcome.keep);
        if (outcome.verdict !== null) next.set(key, outcome.verdict);
      }
      if (!alive()) return;
      retainedRef.current = kept;
      setVerdicts((current) => (sameVerdicts(current, next) ? current : next));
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
        // One re-read per transition; the set survives a re-subscription.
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
    episodesRef.current = episodes;
    if (enabled) recompute(() => true);
  }, [enabled, recompute, episodes]);

  return verdicts;
}
