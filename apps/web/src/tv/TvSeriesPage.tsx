import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactElement } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { toApiError } from '../api/client';
import { canCancel } from '../api/queue';
import { openQueueStream } from '../api/queueStream';
import { playerSrc, playerToken } from '../api/playback';
import type { PlaybackDTO } from '../api/types';
import { playbackTarget } from '../player/playbackTarget';
import { useApi } from '../state/useApi';
import {
  formatLabel,
  airingLabel,
  episodeCode,
  episodeKey,
  episodeOrb,
  EPISODE_ACTION_LEGEND,
  genreChips,
  initialEpisodeIndex,
  isPlayablePlayback,
  isUpcoming,
  nextEpisodeLabel,
  playerSessionUrl,
  playerSupportsTranslation,
  playerTitle,
  playerTranslate,
  progressLabel,
  progressPercent,
  TV_SERIES_LIST_SELECTOR,
  focusScrollDelta,
  scoreBadge,
  seriesMetaLine,
  seriesSynopsis,
  situationFlags,
  situationOf,
  stillSeal,
  subtitlePreference,
  watchFailureReason,
  watchPollVerdict,
  watchStartReason,
  WATCH_FALLBACK_POLL_MS,
  WATCH_POLL_TIMEOUT_MS,
  WATCH_TIMEOUT_MESSAGE,
  SERIES_SITUATIONS,
} from './seriesNavigation';
import type { EpisodeOrb, SeriesSituation } from './seriesNavigation';
import { useTvFocus } from './useTvFocus';
import type { TvFocus, TvStopMap } from './useTvFocus';
import { tvFocusMemory, tvSeriesFocus } from './tvFocusMemory';
import { tvPlayState } from './tvPlayState';
import {
  cancelDownload,
  deleteEpisodeFile,
  fetchDownloadSnapshot,
  fetchEpisodePlayback,
  fetchTvSeries,
  patchTracking,
  removeTvSeries,
  watchEpisode,
} from './tvSeriesApi';
import type {
  TvDownloadSnapshot,
  TvEpisode,
  TvEpisodeProgress,
  TvSeriesDetail,
  TrackingFlags,
} from './tvSeriesApi';
import { downloadSnapshotFromQueue } from './watchReadiness';
import './tvSeries.css';

/**
 * `/tv/series/:id` — one series on the television, laid out like a media server (T37 F5, S4).
 *
 * The whole screen is two columns over the series' own art: the banner (or, when AniList has none,
 * the cover) fills the panel behind a blur and a scrim, the left column carries the title, the facts,
 * the genre chips with the score badge, a paragraph, the situation chips and the subtitle toggle, and
 * the right column is the season as a vertical list of stills the ring walks.
 *
 * Four decisions worth stating, because each one is a bug if it goes the other way:
 *
 * 1. **The list opens where the viewer stopped.** `initialEpisodeIndex` (pure, in
 *    `seriesNavigation`) answers from the api's `progress`, never from the front's own arithmetic:
 *    the last started episode, else the one after the last watched, else the first.
 * 2. **`watched` is the api's word.** The remaining-15% rule lives in `WATCHED_REMAINING_RATIO` on
 *    the api; this screen only re-reads the detail when it comes back into view, which is how the
 *    number is fresh after the player reported progress (`&report=`) without a second rule here.
 * 3. **An episode with nothing to play still opens the player** — through
 *    `POST …/watch`, with a spinner on the item until the answer's playback is playable, and a wait
 *    driven by the queue's own SSE (`event: queue` on `/api/v1/queue/stream`) with a 2 min budget
 *    while the torrent finds peers. The player's own \"Aguardando dados\" overlay is deliberately
 *    not duplicated.
 * 4. **The player is a whole page** (`location.href`), never the desktop's modal: remote keys do not
 *    cross an iframe.
 *
 * The second pass (S2) moved the screen closer to a media server's grammar, and these are the rules
 * that came with it:
 *
 * 5. **The art is the subject.** The backdrop is `blur(10px) brightness(.62)` and the scrim is a
 *    gradient only where text is, so the banner is visible on the right half and the title still
 *    clears AA on the left. A full-screen blur is not "art".
 * 6. **One way out, top-left.** A round arrow leads to `/tv`; the old footer of help texts
 *    ("Informações", "OK assistir", "voltar para estante") is gone, because a remote user reads a
 *    shape faster than a sentence. Escape, keyCode 461 and OK on that button are the same move.
 * 7. **State is a shape, not a sentence.** The circle on each still carries a check, the minutes
 *    watched, the total minutes or a stopwatch, with the ring filled at the watched share; the
 *    words live in `title`/`aria-label`. An episode whose `airDate` is still ahead says `Em breve`,
 *    which is a fact about the calendar and not about the library.
 * 8. **`→` enters the `Baixar` icon.** The still's own Enter plays (or "assistir enquanto baixa"),
 *    while the icon queues the same release and stays put — the difference between "let me watch
 *    this" and "get me this". The two keys the ring cannot own are captured before it (see the
 *    listener in the component); every other key is still the ring's.
 *
 * T44 makes the screen able to delete, from the sofa, both things the user asked about: the episode
 * file (the `Excluir` pill on a still that has one, `→` then OK twice) and the series itself (the
 * last stop of the left column, OK twice). Every destructive press asks first and only the second
 * one writes; `←` and Escape cancel the question, because a remote has no dialog to fall back on.
 */

/** How the last \"assistir enquanto baixa\" went, for the item that asked. */
interface PendingState {
  key: string;
  phase: 'queuing' | 'waiting' | 'error';
  message: string;
}

/** One episode, as the list renders it. */
export interface TvEpisodeRow {
  key: string;
  code: string;
  title: string;
  season: number;
  number: number;
  episodeId: number | null;
  thumbUrl: string | null;
  /** `true` when the api's playback can be opened right now. */
  playable: boolean;
  /** `true` when pressing OK should call `POST …/watch` (aired, known to the tracker, not playable). */
  canWatchNow: boolean;
  /** `true` when the still offers the `Baixar` icon: aired, known, and not already playable. */
  downloadable: boolean;
  /** `true` when this episode's `airDate` is still ahead of the device clock (`Em breve`). */
  upcoming: boolean;
  /**
   * `true` when the tracker holds a library file for the episode (T44). It is what earns the
   * `Excluir` action: the api's `DELETE …/file` is the call for exactly this file, and a row without
   * one has nothing to delete.
   */
  hasFile: boolean;
  /** The built player URL; `null` when there is nothing to open. */
  playerUrl: string | null;
  /** The api's progress row for this episode, verbatim (`null` when never started). */
  progress: TvEpisodeProgress | null;
  /** `assistido` / `faltam 12 min`, from the api's `progress` — now only spoken, never printed. */
  stateLabel: string | null;
  /**
   * `queue_items.id` of an in-flight download the queue would still let the viewer cancel
   * (`queued|published|downloading`, the queue screen's own predicate), else `null` (T40 §5).
   */
  cancelItemId: string | null;
  /** 0–100 of the still's progress bar. */
  percent: number | null;
  /** The circle that replaces the state text: check, minutes, empty ring or stopwatch. */
  orb: EpisodeOrb;
  seal: { label: string; tone: 'success' | 'warning' | 'neutral' } | null;
  /** What the item says when there is nothing to progress through: why, or what OK will do. */
  note: string | null;
}

/**
 * One episode plus the api's answer for it.
 *
 * `playback === null` means \"not worth asking\" (no file and no queue row behind the episode): the
 * item still exists, still walks in the ring, and says what OK would do about it.
 */
export function episodeRow(
  episode: TvEpisode,
  playback: PlaybackDTO | null,
  now: number = Date.now(),
): TvEpisodeRow {
  const playable = isPlayablePlayback(playback);
  const playerUrl = playable ? playerSrc(playback) : null;
  const aired = episode.aired === true;
  const known = episode.id !== null;
  const upcoming = isUpcoming(episode.airDate, now);
  const download = episode.download ?? null;

  return {
    key: episodeKey(episode),
    code: episodeCode(episode.season, episode.number),
    title:
      episode.title === null || episode.title.trim() === ''
        ? `Episódio ${episode.number}`
        : episode.title.trim(),
    season: episode.season,
    number: episode.number,
    episodeId: episode.id,
    thumbUrl: episode.thumbUrl,
    playable,
    canWatchNow: !playable && aired && known && !upcoming,
    downloadable: !playable && aired && known && !upcoming,
    upcoming,
    hasFile: episode.hasFile === true,
    playerUrl,
    progress: episode.progress,
    stateLabel: playable ? progressLabel(episode.progress) : null,
    // A playable episode has its file: there is nothing in flight left to cancel.
    cancelItemId:
      !playable && download !== null && canCancel(download.state) ? download.queueItemId : null,
    percent: playable ? progressPercent(episode.progress) : null,
    orb: episodeOrb({ airDate: episode.airDate, progress: episode.progress, now }),
    // T46 §2: a still with a file says "ready to watch"; "ao vivo" is only for an episode that is
    // not downloaded, where the track really is a live translation.
    seal: stillSeal({
      hasFile: episode.hasFile === true,
      playable,
      subtitle: playback?.subtitle?.state ?? null,
    }),
    note:
      playable || upcoming
        ? null
        : !aired
          ? 'ainda não foi ao ar'
          : playedReason(episode, playback),
  };
}

/**
 * What OK will do on an episode the api cannot play yet, in the item's own words.
 *
 * An aired episode the tracker knows about is always \"assistir enquanto baixa\": that is the whole
 * point of the action, and the api's internal code (`no_download`, `file_missing`) is not something
 * a viewer on a sofa can act on. Only an episode with no persisted row (synthetic, read-only) has
 * nothing to offer, and then the api's sentence is the honest one.
 */
const playedReason = (episode: TvEpisode, playback: PlaybackDTO | null): string => {
  if (episode.id !== null) return 'Assistir enquanto baixa';
  return playback?.reason?.trim() ?? 'sem arquivo';
};

/** One chip of the left column: a situation, or the subtitle toggle. */
export interface TvChip {
  key: string;
  label: string;
  active: boolean;
  description: string;
}

/** The chips, in ring order: the three situations, then the automatic subtitle. */
export function seriesChips(
  tracking: { monitored: boolean; autoDownload: boolean },
  subtitleOn: boolean,
): TvChip[] {
  const active = situationOf(tracking);
  const situations: TvChip[] = SERIES_SITUATIONS.map((chip) => ({
    key: `situation:${chip.id}`,
    label: chip.label,
    active: chip.id === active,
    description: chip.description,
  }));
  return [
    ...situations,
    {
      key: 'subtitle',
      label: 'Legenda PT-BR automática',
      active: subtitleOn,
      description: subtitleOn
        ? 'o player traduz a legenda enquanto o episódio roda'
        : 'o player usa a legenda como veio, sem traduzir',
    },
  ];
}

/**
 * The circle on a still (S2, pedido 5) — what replaced `assistido`, `faltam 12 min` and
 * `não iniciado` on the screen.
 *
 * Four faces and one ring: a check (watched, ring full), the minutes watched (in progress, ring at
 * the watched share), the total minutes (never started, ring empty) and a stopwatch (not aired yet,
 * ring empty). Everything a viewer needs in a word goes to `title` and to the still's `aria-label`;
 * what stays in the room is a shape that can be read from the sofa.
 *
 * The fill is a CSS custom property (`--tv-ring`) and the stylesheet turns it into a
 * `conic-gradient`, so the number is the only thing React knows and the arc is the paint's business.
 */
function EpisodeOrbView({ orb }: { orb: EpisodeOrb }): ReactElement {
  return (
    <span
      className="tv-series-orb"
      data-tv-orb={orb.variant}
      data-ring-percent={String(orb.percent)}
      data-partial={orb.partial ? 'true' : 'false'}
      style={{ ['--tv-ring']: String(orb.percent) } as CSSProperties}
      title={orb.label}
      aria-hidden="true"
    >
      <span className="tv-series-orb-ring" />
      <span className="tv-series-orb-face">
        {orb.variant === 'watched' ? (
          <svg className="tv-series-orb-glyph" viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M5 12.5 10 17.5 19 7"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        ) : orb.variant === 'soon' ? (
          <svg className="tv-series-orb-glyph" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="13" r="7.4" fill="none" stroke="currentColor" strokeWidth="2.2" />
            <path
              d="M10 2.6h4M12 9.6v3.8l2.4 1.7"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
          </svg>
        ) : orb.minutes === null ? (
          <svg className="tv-series-orb-glyph" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M9 6.5 18 12 9 17.5Z" fill="currentColor" />
          </svg>
        ) : (
          <>
            <span className="tv-series-orb-minutes">{orb.partial ? '<1' : orb.minutes}</span>
            <span className="tv-series-orb-unit">m</span>
          </>
        )}
      </span>
    </span>
  );
}

/** The `Baixar` icon inside a still (S2, pedido 6): queue it, never leave the screen. */
function DownloadGlyph(): ReactElement {
  return (
    <svg className="tv-series-download-glyph" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M12 4.5v9.5m0 0 3.6-3.6M12 14l-3.6-3.6M5.5 18.5h13"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * The stops of the screen (T46 §1), in the screen's own order — never the DOM's.
 *
 * Four rows, not three: the removal stop is *below* the buttons of the first line, not the last
 * item of the chips row. That distinction is the fix the viewer asked for: `←` from the season can
 * only land on the first line (`back`/chips), `↓` on that line is the way to "Remover da
 * biblioteca", and `↑` from removal can only climb back to the first line — never into the `Excluir`
 * action a still carries on its right.
 */
const BACK_ROW = 0;
const CHIP_ROW = 1;
const REMOVE_ROW = 2;
const EPISODE_ROW = 3;
export const TV_SERIES_STOP_ROWS = Object.freeze({
  back: BACK_ROW,
  chips: CHIP_ROW,
  remove: REMOVE_ROW,
  episodes: EPISODE_ROW,
});

/**
 * How long the card takes to leave (T46 §6). The DELETE runs in parallel; the route change waits
 * for the animation so the viewer sees the item leave instead of the screen blinking away.
 */
export const REMOVAL_ANIMATION_MS = 220;

/**
 * The explicit map the ring walks (T46 §1). It is exported so the keyboard tests can read the same
 * statement the screen uses instead of inferring it from the rendered order.
 */
export function tvSeriesStopMap(chipCount: number, episodeCount: number): TvStopMap {
  return [
    // Back: ↓ hands over to the chips; ↑ has nowhere to go (it is the top of the screen).
    { axis: 'horizontal', count: 1, down: CHIP_ROW },
    // The first line: ←/→ walk back and the chips, ↑ returns to the back arrow, ↓ is removal.
    {
      axis: 'horizontal',
      count: Math.max(0, chipCount),
      up: BACK_ROW,
      down: REMOVE_ROW,
      right: EPISODE_ROW,
    },
    // Removal: a row of its own. ↑ is the first line; ↓ enters the season.
    { axis: 'horizontal', count: 1, up: CHIP_ROW, down: EPISODE_ROW },
    // The season: ↑/↓ walk it, ← is the first line. → is the row's own action, intercepted by the
    // screen before the ring (Baixar / Cancelar / Excluir).
    { axis: 'vertical', count: Math.max(0, episodeCount), left: CHIP_ROW },
  ];
}

export function TvSeriesPage(): ReactElement {
  const { id } = useParams<{ id: string }>();
  const seriesId = Number(id);
  const navigate = useNavigate();

  /**
   * The screen's one way out (S2, pedido 2): the round button, Escape and the webOS back key all land
   * on the shelf.
   *
   * `navigate('/tv')` and not `history.back()`: the library is a *route* of this app, and a viewer who
   * arrived from a deep link (or from the player) has no history entry that leads there. On this
   * screen the destination is known.
   */
  const leaveToLibrary = useCallback((): void => {
    navigate('/tv');
  }, [navigate]);

  const detail = useApi((signal) => fetchTvSeries(seriesId, { signal }), [seriesId]);
  const series: TvSeriesDetail | null = detail.data;

  const episodes = useMemo<TvEpisode[]>(
    () =>
      (series?.episodes ?? [])
        .slice()
        // Ascending, always: the list's order is the season's order, whatever order the read kept.
        .sort((a, b) => (a.season === b.season ? a.number - b.number : a.season - b.season)),
    [series],
  );

  /**
   * Progress is the api's arithmetic; the screen only re-reads it. A whole-page trip to the player
   * and back is a fresh document, and `pageshow` is the moment the browser says the page is live
   * again — that is when the episode the viewer just watched needs its new position.
   */
  const { reload } = detail;
  useEffect(() => {
    let seen = false;
    const refresh = (): void => {
      if (!seen) {
        seen = true;
        return;
      }
      reload();
    };
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('pageshow', refresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('pageshow', refresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reload]);

  /* --- playback of the episodes that can possibly have some ----------------- */

  const playbackKey = episodes
    .filter(
      (episode) => episode.id !== null && (episode.hasFile || (episode.download ?? null) !== null),
    )
    .map((episode) => episode.id)
    .join(',');
  const [playbacks, setPlaybacks] = useState<Readonly<Record<number, PlaybackDTO>>>({});
  const [answeredKey, setAnsweredKey] = useState<string | null>(null);

  useEffect(() => {
    if (playbackKey === '') return;
    let active = true;
    const controller = new AbortController();

    void Promise.all(
      playbackKey.split(',').map(async (rawId): Promise<readonly [number, PlaybackDTO | null]> => {
        const episodeId = Number(rawId);
        try {
          return [
            episodeId,
            await fetchEpisodePlayback(episodeId, { signal: controller.signal }),
          ] as const;
        } catch {
          return [episodeId, null] as const;
        }
      }),
    ).then((entries) => {
      if (!active) return;
      const next: Record<number, PlaybackDTO> = {};
      for (const [episodeId, answer] of entries) if (answer !== null) next[episodeId] = answer;
      setPlaybacks(next);
      setAnsweredKey(playbackKey);
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [playbackKey]);

  const backendReady = playbackKey === '' || answeredKey === playbackKey;

  /* --- the situation chips -------------------------------------------------- */

  const [tracking, setTracking] = useState<TrackingFlags | null>(null);
  const trackingRef = useRef<TrackingFlags | null>(null);
  const liveTracking: TrackingFlags =
    tracking ??
    (series === null
      ? { monitored: false, autoDownload: false }
      : { monitored: series.monitored, autoDownload: series.autoDownload });
  trackingRef.current = liveTracking;

  const [notice, setNotice] = useState<string | null>(null);
  /** What the screen just did (a cancelled download), in the accent tone — not an error. */
  const [flash, setFlash] = useState<string | null>(null);

  const applySituation = useCallback(
    (situation: SeriesSituation): void => {
      const previous = trackingRef.current;
      const flags = situationFlags(situation);
      if (
        previous !== null &&
        previous.monitored === flags.monitored &&
        previous.autoDownload === flags.autoDownload
      ) {
        return;
      }
      // Optimistic: the chip changes under the viewer's finger, and goes back if the api refuses.
      setTracking(flags);
      setNotice(null);
      void patchTracking(seriesId, flags).then(
        (answer) => setTracking(answer),
        (reason: unknown) => {
          if (previous !== null) setTracking(previous);
          setNotice(`Não foi possível mudar a situação: ${toApiError(reason).message}`);
        },
      );
    },
    [seriesId],
  );

  /* --- the automatic PT-BR subtitle ----------------------------------------- */

  const chosen = useRef(subtitlePreference.read() !== null);
  const [subtitleOn, setSubtitleOn] = useState<boolean>(() => subtitlePreference.read() ?? true);

  const toggleSubtitle = useCallback((): void => {
    chosen.current = true;
    setSubtitleOn((current) => {
      const next = !current;
      subtitlePreference.write(next);
      return next;
    });
  }, []);

  /**
   * The default comes from the player's own capability (`GET /api/session` → `sub_translate`), asked
   * once, on the player's origin, with the token the deep link already carries. A viewer who has
   * pressed the chip owns the answer from then on (`chosen`), and a read that fails leaves the
   * default alone instead of flipping the chip under them.
   */
  const sessionAsked = useRef(false);
  const firstPlayerUrl = useMemo<string | null>(() => {
    for (const playback of Object.values(playbacks)) {
      const url = playerSrc(playback);
      if (url !== null) return url;
    }
    return null;
  }, [playbacks]);

  useEffect(() => {
    if (chosen.current || sessionAsked.current || firstPlayerUrl === null) return;
    const url = playerSessionUrl(firstPlayerUrl, playerToken());
    if (url === null) return;
    sessionAsked.current = true;
    void fetch(url, { headers: { accept: 'application/json' } })
      .then((response) => (response.ok ? response.json() : null))
      .then((session: unknown) => {
        if (chosen.current || session === null) return;
        setSubtitleOn(playerSupportsTranslation(session));
      })
      .catch(() => {
        // The player did not answer: the default stands (`true`, the shipped player supports it).
      });
  }, [firstPlayerUrl]);

  /* --- the rows ------------------------------------------------------------- */

  const rows = useMemo<TvEpisodeRow[]>(() => {
    // One clock for the whole list: two rows must not disagree about "now" by a millisecond, and
    // `airDate > now` is what decides `Em breve` (S2, pedido 4).
    const now = Date.now();
    return episodes.map((episode) =>
      episodeRow(episode, episode.id === null ? null : (playbacks[episode.id] ?? null), now),
    );
  }, [episodes, playbacks]);

  const chips = useMemo<TvChip[]>(
    () => seriesChips(liveTracking, subtitleOn),
    [liveTracking, subtitleOn],
  );

  /* --- playing -------------------------------------------------------------- */

  const [pending, setPending] = useState<PendingState | null>(null);
  const alive = useRef(true);

  /** The wait in flight: the episode, and when it started (the budget's origin). */
  const watching = useRef<{ row: TvEpisodeRow; startedAt: number } | null>(null);
  /** The 2 min budget: one timer, and it never fetches. */
  const budgetTimer = useRef<number | null>(null);
  /** The fallback poll's single timer — armed only while the stream is not live. */
  const fallbackTimer = useRef<number | null>(null);
  /** `openQueueStream`'s idempotent close; `null` while nothing is being watched. */
  const closeStream = useRef<(() => void) | null>(null);
  /** Whether the relay's last word was `hub: live`; the fallback's only switch. */
  const streamLive = useRef(false);

  /**
   * Ends the wait: the subscription, both timers and the pending row.
   *
   * Idempotent on purpose — `openPlayer`, both terminal verdicts and unmount all call it, and a
   * second call must not close a subscription the first one already closed.
   */
  const stopPolling = useCallback((): void => {
    if (budgetTimer.current !== null) {
      window.clearTimeout(budgetTimer.current);
      budgetTimer.current = null;
    }
    if (fallbackTimer.current !== null) {
      window.clearTimeout(fallbackTimer.current);
      fallbackTimer.current = null;
    }
    const close = closeStream.current;
    closeStream.current = null;
    streamLive.current = false;
    watching.current = null;
    if (close !== null) close();
  }, []);
  useEffect(
    () => () => {
      alive.current = false;
      stopPolling();
    },
    [stopPolling],
  );

  /**
   * Opens the player — **in this app**, on its own route (T38).
   *
   * What used to be here was `location.href = playerUrlWith(...)`: a whole-page navigation to the
   * player's own origin, with `&report=`/`&translate=1` appended, and a fresh document on the way
   * back. The player is now a library the app mounts, so the answer travels through the router as
   * `state` and the return trip is a route, not a browser gesture. The stop is still written first,
   * because the series screen is re-entered (and re-reads the season) when the player closes.
   *
   * Only a playback whose target is mountable leaves the screen: an answer with neither a hash+index
   * nor a local ref is not something the library can open.
   */
  const openPlayer = useCallback(
    (row: TvEpisodeRow, playback: PlaybackDTO | null): void => {
      const answer =
        playback ?? (row.episodeId === null ? null : (playbacks[row.episodeId] ?? null));
      if (answer === null || playbackTarget(answer) === null) return;
      stopPolling();
      setPending(null);
      tvFocusMemory.remember(tvSeriesFocus(seriesId), row.key);
      navigate('/tv/play', {
        state: tvPlayState({
          playback: answer,
          title: playerTitle(row.season, row.number, series?.titleRomaji ?? null),
          seriesId: Number.isSafeInteger(seriesId) && seriesId > 0 ? seriesId : null,
          episodeId: row.episodeId,
          // The api's verdict decides, exactly as the desktop modal does (T40 §7): a file that
          // already carries PT-BR is never translated, and the chip only speaks for a `live` track.
          translate: playerTranslate(answer, subtitleOn),
        }),
      });
    },
    [navigate, playbacks, series?.titleRomaji, seriesId, stopPolling, subtitleOn],
  );

  /**
   * Waits for one episode, driven by the queue stream instead of a 4 s poll (T38.1).
   *
   * Three things arrive, and only one of them is a request:
   *
   * 1. **One initial `GET …/download`.** The stream answers a connect with a `queue` frame, but not
   *    before the socket is up; a row that is already terminal must not spin until then.
   * 2. **The pushes.** Every `event: queue` frame is translated by `downloadSnapshotFromQueue` and
   *    handed to the same `watchPollVerdict` the poll used, so `ready` still means "re-read
   *    `/playback` and open the player" and a terminal row still stops the spinner.
   * 3. **The budget.** One `setTimeout` of `WATCH_POLL_TIMEOUT_MS`, and it does not fetch: it just
   *    ends a wait the queue stopped talking about.
   *
   * While the relay reports the hub as not live (`down`/`reconnecting`) or the `EventSource` is
   * closed, the screen falls back to `fetchDownloadSnapshot` on `WATCH_FALLBACK_POLL_MS` — slow, so
   * it is a safety net and not a competing source of truth. The first `hub: live` stops it.
   */
  const beginWatch = useCallback(
    (row: TvEpisodeRow): void => {
      if (row.episodeId === null) return;
      // `episodeId` is captured here: the narrowing above does not reach the closures below, and
      // every one of them re-reads `/playback` for this same episode.
      const episodeId: number = row.episodeId;
      const startedAt = Date.now();
      watching.current = { row, startedAt };

      const stillWatching = (): boolean => alive.current && watching.current !== null;

      /**
       * Ends the wait with the reason the queue gave (T40 §6): a cancellation, an importer failure
       * and a swap that lost its peers are different sentences, and the budget is the last resort.
       */
      function fail(message: string): void {
        stopPolling();
        setPending({ key: row.key, phase: 'error', message });
      }

      function armFallback(): void {
        if (fallbackTimer.current !== null) return;
        fallbackTimer.current = window.setTimeout(() => {
          fallbackTimer.current = null;
          void pollSnapshot();
        }, WATCH_FALLBACK_POLL_MS);
      }

      async function pollSnapshot(): Promise<void> {
        const snapshot = await fetchDownloadSnapshot(seriesId, row.season, row.number).catch(
          () => null,
        );
        await settle(snapshot);
      }

      async function settle(snapshot: TvDownloadSnapshot | null): Promise<void> {
        if (!stillWatching()) return;
        const verdict = watchPollVerdict(snapshot, Date.now() - startedAt);
        if (verdict === 'failed') {
          fail(watchFailureReason(snapshot));
          return;
        }
        if (verdict === 'wait') {
          // `wait` issues nothing here: a push has already said everything there is to say.
          if (!streamLive.current) armFallback();
          return;
        }

        const playback = await fetchEpisodePlayback(episodeId);
        if (!stillWatching()) return;
        if (isPlayablePlayback(playback)) {
          openPlayer(row, playback);
          return;
        }
        // The row is imported but `/playback` has nothing to mount yet. The queue has no further
        // frame to send about it, so the fallback watches that last step (and the budget ends it).
        armFallback();
      }

      budgetTimer.current = window.setTimeout(
        () => fail(WATCH_TIMEOUT_MESSAGE),
        WATCH_POLL_TIMEOUT_MS,
      );
      void pollSnapshot();

      closeStream.current = openQueueStream({
        onQueue: (snapshot) => {
          if (!stillWatching()) return;
          void settle(
            downloadSnapshotFromQueue(snapshot.items, {
              seriesId,
              season: row.season,
              episode: row.number,
            }),
          );
        },
        onState: (state) => {
          if (!stillWatching()) return;
          streamLive.current = state === 'live';
          if (streamLive.current) {
            if (fallbackTimer.current !== null) {
              window.clearTimeout(fallbackTimer.current);
              fallbackTimer.current = null;
            }
            return;
          }
          armFallback();
        },
        onConnection: (connection) => {
          // A closed link can deliver no frame at all until `EventSource` reconnects, whatever the
          // hub's last state was.
          if (!stillWatching() || connection !== 'closed') return;
          streamLive.current = false;
          armFallback();
        },
      });
    },
    [openPlayer, seriesId, stopPolling],
  );

  /**
   * \"Assistir enquanto baixa\": queue the episode and wait for the player to be able to open it.
   *
   * The POST is the slow half (it searches indexers and grabs), so the spinner starts before the
   * request, not after it. A playable playback in the answer (200, or a 202 whose torrent is already
   * live) opens the player immediately — the player's own \"Aguardando dados\" screen is the right
   * overlay from that point on, and duplicating it here would be two spinners for one wait.
   */
  const startWatch = useCallback(
    async (row: TvEpisodeRow): Promise<void> => {
      if (row.episodeId === null) return;
      stopPolling();
      setPending({ key: row.key, phase: 'queuing', message: 'Preparando o player…' });

      try {
        const answer = await watchEpisode(seriesId, row.season, row.number);
        if (!alive.current) return;
        if (isPlayablePlayback(answer.playback)) {
          openPlayer(row, answer.playback);
          return;
        }
        setPending({ key: row.key, phase: 'waiting', message: 'Preparando o player…' });
        beginWatch(row);
      } catch (reason: unknown) {
        if (!alive.current) return;
        const error = toApiError(reason);
        setPending({
          key: row.key,
          phase: 'error',
          message: watchStartReason(error.status, error.code),
        });
      }
    },
    [beginWatch, openPlayer, seriesId, stopPolling],
  );

  /* --- the ring ------------------------------------------------------------- */

  const remembered = useRef<string | null>(tvFocusMemory.recall(tvSeriesFocus(seriesId)));

  const initial = useMemo<TvFocus | null>(() => {
    if (rows.length === 0) return null;
    const rememberedKey = remembered.current;
    if (rememberedKey !== null) {
      const index = rows.findIndex((row) => row.key === rememberedKey);
      if (index >= 0) return { row: EPISODE_ROW, index };
    }
    // Where the viewer stopped: the last started episode, else the next one, else the first.
    return { row: EPISODE_ROW, index: initialEpisodeIndex(rows) };
  }, [rows]);

  /** The episode whose `Baixar` icon the ring is standing on, by row key (`null`: on the still). */
  const [inDownload, setInDownload] = useState<string | null>(null);
  /** The episode whose `Cancelar` action the ring entered, by row key (T40 §5). */
  const [inCancel, setInCancel] = useState<string | null>(null);
  /** The row whose cancellation is waiting for the viewer's confirmation (T40 §5). */
  const [confirmCancel, setConfirmCancel] = useState<string | null>(null);
  /** The episode whose `Excluir` action the ring entered, by row key (T44). */
  const [inDelete, setInDelete] = useState<string | null>(null);
  /** The row whose file deletion is waiting for the viewer's confirmation (T44). */
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  /** The series removal is in its second step: the first OK only asked (T44). */
  const [confirmRemoveSeries, setConfirmRemoveSeries] = useState(false);
  /** The removal write is in flight; a second press must not send another DELETE. */
  const [removingSeries, setRemovingSeries] = useState(false);

  /**
   * `Baixar` (S2, pedido 6): queue the episode and **stay on the screen**.
   *
   * Same `POST …/watch` the OK key uses, minus the trip: `startWatch` opens the player as soon as the
   * api answers playable, which is exactly what a viewer who pressed the download icon did *not* ask
   * for. The spinner is the item's own, and it ends at the answer — no poll, because nothing here
   * waits for the player to be ready.
   */
  const downloadOnly = useCallback(
    async (row: TvEpisodeRow): Promise<void> => {
      if (row.episodeId === null) return;
      stopPolling();
      setPending({ key: row.key, phase: 'queuing', message: 'Baixando…' });
      try {
        await watchEpisode(seriesId, row.season, row.number);
        if (!alive.current) return;
        setPending(null);
      } catch (reason: unknown) {
        if (!alive.current) return;
        setPending({
          key: row.key,
          phase: 'error',
          message:
            toApiError(reason).code === 'no_release'
              ? 'nenhum release disponível'
              : 'não foi possível baixar',
        });
      }
    },
    [seriesId, stopPolling],
  );

  /**
   * `Cancelar` (T40 §5): the queue screen's action, from the sofa.
   *
   * Same route (`POST /api/v1/queue/:id/cancel`) and same predicate (`canCancel`) as the queue page,
   * so the screen never offers a cancel the api would refuse — it is destructive (it writes
   * `cancelled` and removes the torrent with its local data), which is why the action asks the
   * viewer to confirm before it runs. The item belongs to the row, not to the queue screen.
   */
  const cancelRow = useCallback(
    async (row: TvEpisodeRow): Promise<void> => {
      if (row.cancelItemId === null) return;
      stopPolling();
      setPending({ key: row.key, phase: 'queuing', message: 'Cancelando…' });
      try {
        await cancelDownload(row.cancelItemId);
        if (!alive.current) return;
        setPending(null);
        setInCancel(null);
        setConfirmCancel(null);
        setFlash('Download cancelado');
        // The row's state lives on the api: re-read the season so the spinner and the action go.
        reload();
      } catch (reason: unknown) {
        if (!alive.current) return;
        setPending({
          key: row.key,
          phase: 'error',
          message: `não foi possível cancelar: ${toApiError(reason).message}`,
        });
      }
    },
    [reload, stopPolling],
  );

  /** First press on `Cancelar`: nothing destructive happens, the row asks (T40 §5). */
  const askCancel = useCallback((row: TvEpisodeRow): void => {
    if (row.cancelItemId === null) return;
    setInDownload(null);
    setInCancel(row.key);
    setConfirmCancel(row.key);
    setFlash(null);
  }, []);

  /**
   * `Excluir` (T44): delete the episode's file from the sofa.
   *
   * The desktop's route, unchanged (`DELETE …/file`), which unlinks the library file and clears the
   * episode's `has_file`. It is destructive and undoable only by downloading the episode again, so
   * the ring asks first (the second OK does it) — the same grammar as `Cancelar`, which is the one
   * the viewer already learned on this row.
   */
  const deleteRow = useCallback(
    async (row: TvEpisodeRow): Promise<void> => {
      if (row.episodeId === null || !row.hasFile) return;
      stopPolling();
      setPending({ key: row.key, phase: 'queuing', message: 'Excluindo…' });
      try {
        await deleteEpisodeFile(seriesId, row.season, row.number);
        if (!alive.current) return;
        setPending(null);
        setInDelete(null);
        setConfirmDelete(null);
        setFlash('Arquivo excluído');
        // `hasFile` lives on the api: re-read the season so the action and the circle follow it.
        reload();
      } catch (reason: unknown) {
        if (!alive.current) return;
        setPending({
          key: row.key,
          phase: 'error',
          message: `não foi possível excluir: ${toApiError(reason).message}`,
        });
      }
    },
    [reload, seriesId, stopPolling],
  );

  /** First press on `Excluir`: the row asks, and ← (or a second thought) backs out. */
  const askDelete = useCallback((row: TvEpisodeRow): void => {
    if (!row.hasFile) return;
    setInDownload(null);
    setInCancel(null);
    setInDelete(row.key);
    setConfirmDelete(row.key);
    setFlash(null);
  }, []);

  /**
   * `Remover da biblioteca` (T44), the series' own destructive verb — now with the card's exit
   * animation (T46 §6).
   *
   * `deleteFiles=false` is spelled out: on a television the files staying on the server is the only
   * sensible outcome, and the screen never asks the api to unlink anything behind the viewer's back.
   * After the `204` the route names a series that no longer exists, so the screen leaves for the
   * shelf instead of re-reading a 404. The DELETE and the card's fade/collapse run together: the
   * surface of the confirmation is the animated card, never a red block on the control.
   */
  const removeSeriesNow = useCallback(async (): Promise<void> => {
    if (removingSeries || !Number.isInteger(seriesId) || seriesId <= 0) return;
    setRemovingSeries(true);
    try {
      await Promise.all([
        removeTvSeries(seriesId, { deleteFiles: false }),
        new Promise<void>((resolve) => window.setTimeout(resolve, REMOVAL_ANIMATION_MS)),
      ]);
      if (!alive.current) return;
      setFlash('Série removida');
      navigate('/tv');
    } catch (reason: unknown) {
      if (!alive.current) return;
      setRemovingSeries(false);
      setConfirmRemoveSeries(false);
      setNotice(`Não foi possível remover a série: ${toApiError(reason).message}`);
    }
  }, [navigate, removingSeries, seriesId]);

  /**
   * The first OK only asks. The question is painted on the button itself and on the hint line, so a
   * viewer who pressed OK by accident reads what the second press would do before making it.
   */
  const askRemoveSeries = useCallback((): void => {
    if (removingSeries) return;
    setFlash(null);
    setNotice(null);
    if (confirmRemoveSeries) {
      void removeSeriesNow();
      return;
    }
    setConfirmRemoveSeries(true);
  }, [confirmRemoveSeries, removeSeriesNow, removingSeries]);

  /**
   * Escape and the webOS back key, with the two-step questions in front of them (T44).
   *
   * A question in progress is what "back" cancels: leaving the screen would throw the question away
   * *and* take the viewer out of the screen they were still deciding on. Only with nothing pending
   * does the key mean the old thing — the shelf.
   */
  const handleBack = useCallback((): void => {
    if (inDelete !== null) {
      setInDelete(null);
      setConfirmDelete(null);
      return;
    }
    if (inCancel !== null) {
      setInCancel(null);
      setConfirmCancel(null);
      return;
    }
    if (confirmRemoveSeries) {
      setConfirmRemoveSeries(false);
      return;
    }
    leaveToLibrary();
  }, [confirmRemoveSeries, inCancel, inDelete, leaveToLibrary]);

  const activate = useCallback(
    (
      focus: TvFocus,
      /**
       * `key` is the ring pressing OK on what it stands on; `pointer` is a click, which is a target
       * and never a sub-control. The distinction is the whole of T40 §1: a click used to be read as
       * "the ring is inside `Baixar`", so it downloaded instead of playing, and the second click
       * was the one the viewer meant.
       */
      source: 'key' | 'pointer' = 'key',
    ): void => {
      if (focus.row === BACK_ROW) {
        leaveToLibrary();
        return;
      }
      if (focus.row === REMOVE_ROW) {
        askRemoveSeries();
        return;
      }
      if (focus.row === CHIP_ROW) {
        const chip = chips[focus.index];
        if (chip === undefined) return;
        if (chip.key === 'subtitle') {
          toggleSubtitle();
          return;
        }
        const situation = chip.key.slice('situation:'.length) as SeriesSituation;
        applySituation(situation);
        return;
      }

      const row = rows[focus.index];
      if (row === undefined) return;
      // Belt and braces: the download icon's Enter never reaches the ring (the screen intercepts it
      // before), but if it ever did, the screen must download instead of opening the player.
      if (source === 'key' && inDownload !== null && inDownload === row.key) {
        void downloadOnly(row);
        return;
      }
      if (row.playable) {
        openPlayer(row, row.episodeId === null ? null : (playbacks[row.episodeId] ?? null));
        return;
      }
      if (row.canWatchNow) void startWatch(row);
    },
    [
      applySituation,
      askRemoveSeries,
      chips,
      downloadOnly,
      inDownload,
      leaveToLibrary,
      openPlayer,
      playbacks,
      rows,
      startWatch,
      toggleSubtitle,
    ],
  );

  /**
   * The ring's rows, and whether it is listening at all.
   *
   * The season is a fetch: while `series` is `null` there is no stop to be on, and the old
   * `enabled: … && rows.length > 0` did not merely skip the paint — it skipped the **listener**, so
   * every press made during the read was thrown away (T40 §1). The ring is now installed for the
   * whole life of the screen and the presses it cannot apply yet are buffered by the hook, which
   * replays them on the first render that has a season.
   */
  const ringRows = useMemo<readonly number[]>(
    () => (series === null ? [0, 0, 0, 0] : [1, chips.length, 1, rows.length]),
    [chips.length, rows.length, series],
  );

  const ringMap = useMemo<TvStopMap>(
    () => tvSeriesStopMap(chips.length, rows.length),
    [chips.length, rows.length],
  );

  const ring = useTvFocus({
    rows: ringRows,
    layout: 'columns',
    map: ringMap,
    // Installed for the whole life of the screen (T40 §1): a press during the read is buffered, and
    // Escape/461 keeps a way out even on the read that failed, where no stop will ever exist.
    enabled: true,
    initial,
    onActivate: activate,
    onBack: handleBack,
  });

  /** One click, one action (T40 §1): the pointer picks the stop, then activates exactly it. */
  const focusCard = ring.focusOn;
  /** What a pointer press down does: the ring follows the cursor and drops any sub-control. */
  const focusByPointer = useCallback(
    (focus: TvFocus): void => {
      setInDownload(null);
      setInCancel(null);
      setConfirmCancel(null);
      setInDelete(null);
      setConfirmDelete(null);
      setConfirmRemoveSeries(false);
      focusCard(focus.row, focus.index);
    },
    [focusCard],
  );
  const activateByPointer = useCallback(
    (focus: TvFocus): void => {
      // A pointer is never "inside" a sub-control: it lands on the row, and on the row it activates
      // the row. The old `onFocus` of the icon moved this state on any focus, including this one.
      focusByPointer(focus);
      activate(focus, 'pointer');
    },
    [activate, focusByPointer],
  );

  /**
   * The banner is a control now (T40 §1), not decoration: clicking the art focuses and activates the
   * still it belongs to — the one the ring is on, or the episode the screen would open on when the
   * ring is standing on a chip.
   */
  const activateFromBanner = useCallback((): void => {
    const at = ring.focused;
    const index = at !== null && at.row === EPISODE_ROW ? at.index : initialEpisodeIndex(rows);
    if (rows[index] === undefined) return;
    activateByPointer({ row: EPISODE_ROW, index });
  }, [activateByPointer, ring.focused, rows]);

  /* --- inside the row's actions --------------------------------------------- */

  /** Any real move of the ring leaves the sub-controls: the states must never disagree on screen. */
  const ringRow = ring.focused?.row ?? -1;
  const ringKey = ring.focused === null ? null : (rows[ring.focused.index]?.key ?? null);
  /** The ring is on the removal stop, which is the row below the first line (T46 §1). */
  const removeStopFocused = ring.focused !== null && ring.focused.row === REMOVE_ROW;
  useEffect(() => {
    setInDownload(null);
    setInCancel(null);
    setConfirmCancel(null);
    setInDelete(null);
    setConfirmDelete(null);
  }, [ringKey, ringRow]);

  /**
   * The series question is cleared by leaving *its* stop, not by any ring move (T44): the stop is a
   * control of the left column, so a pointer press on it moves the ring there — an effect keyed on
   * the ring's row/key would clear the question the same click just asked.
   */
  useEffect(() => {
    if (!removeStopFocused) setConfirmRemoveSeries(false);
  }, [removeStopFocused]);

  /**
   * The keys the ring cannot own (S2, pedido 6; T40 §5), captured on the window **before** it.
   *
   * `useTvFocus` listens on `window` in the bubble phase and deliberately swallows every arrow and
   * Enter; a capture listener on the same target runs first, and `stopPropagation` keeps the press
   * from ever reaching the ring. That is what lets `→` enter the row's action inside the still
   * instead of leaving the season sideways, `Enter` there download (or ask to cancel) without
   * navigating, and `←` come back to the still.
   *
   * While the ring is inside an action every other key stays the ring's: `↑`/`↓` walk the season
   * (and the clear effect above takes the action back off), and Escape/461 still climb out.
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (inDownload !== null) {
        if (event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          const row = rows.find((candidate) => candidate.key === inDownload);
          if (row !== undefined) void downloadOnly(row);
          return;
        }
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          event.stopPropagation();
          setInDownload(null);
          return;
        }
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        return;
      }

      if (inCancel !== null) {
        // The cancellation is destructive on the api, so Enter asks first and only the second Enter
        // does it; `←` leaves the action without touching the download.
        if (event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          const row = rows.find((candidate) => candidate.key === inCancel);
          if (row === undefined) return;
          if (confirmCancel === row.key) void cancelRow(row);
          else setConfirmCancel(row.key);
          return;
        }
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          event.stopPropagation();
          setInCancel(null);
          setConfirmCancel(null);
          return;
        }
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        return;
      }

      if (inDelete !== null) {
        // T44, the same grammar as `Cancelar`: the first Enter asks, the second deletes the file,
        // and `←` puts the ring back on the still without touching anything.
        if (event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          const row = rows.find((candidate) => candidate.key === inDelete);
          if (row === undefined) return;
          if (confirmDelete === row.key) void deleteRow(row);
          else setConfirmDelete(row.key);
          return;
        }
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          event.stopPropagation();
          setInDelete(null);
          setConfirmDelete(null);
          return;
        }
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        return;
      }

      const focused = ring.focused;
      if (event.key !== 'ArrowRight' || focused === null || focused.row !== EPISODE_ROW) return;
      const row = rows[focused.index];
      if (row === undefined) return;
      // Only a still with something to do on the right grows an action: a playable episode has a
      // file to delete (T44), a future one has no release to grab, and one already downloading
      // offers the cancel.
      if (!row.downloadable && row.cancelItemId === null && !row.hasFile) return;
      event.preventDefault();
      event.stopPropagation();
      if (row.hasFile) {
        setInCancel(null);
        setConfirmCancel(null);
        setInDelete(row.key);
        setConfirmDelete(null);
        return;
      }
      if (row.cancelItemId !== null) {
        setInDownload(null);
        setInCancel(row.key);
        return;
      }
      setInCancel(null);
      setConfirmCancel(null);
      setInDownload(row.key);
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    cancelRow,
    confirmCancel,
    confirmDelete,
    deleteRow,
    downloadOnly,
    inCancel,
    inDelete,
    inDownload,
    ring.focused,
    rows,
  ]);

  /** The icons paint their own ring from state; nothing here steals the DOM focus from the still. */
  const isInsideDownload = useCallback((key: string): boolean => inDownload === key, [inDownload]);
  const isInsideCancel = useCallback((key: string): boolean => inCancel === key, [inCancel]);
  const isInsideDelete = useCallback((key: string): boolean => inDelete === key, [inDelete]);

  /**
   * Keeps the focused episode **centred** in the season's band (T40 §3).
   *
   * The focus engine no longer scrolls this list at all: it used to clamp on `offsetTop` (measured
   * from the positioned column, the "Episódios" heading included) and then this pass corrected "only
   * enough to be whole". Two passes, two rules: a stop near the border moved the list and a stop in
   * the middle did not, so the focused still was never where the eye expects it. Now there is one
   * pass, it runs on every stop, and it aims at the middle of what the viewer sees
   * (`focusScrollDelta`); at the first and last episode the centre becomes the scroller's limit.
   *
   * It measures what is really painted (`getBoundingClientRect`, transform included) and the panel's
   * own height caps the band: the screen is `position: fixed` with `overflow: hidden`, so anything
   * below it is clipped rather than scrollable.
   */
  const pageRef = useRef<HTMLElement | null>(null);
  const centreFocused = useCallback((): void => {
    const list = pageRef.current?.querySelector<HTMLElement>(TV_SERIES_LIST_SELECTOR);
    // `[data-tv-card]` and not any `data-focused`: the row's actions keep their own visible focus
    // (`data-download-focused`/`data-cancel-focused`), and measuring one would scroll by 40px of
    // nothing.
    const card = list?.querySelector<HTMLElement>('[data-tv-card][data-focused="true"]');
    if (list == null || card == null) return;
    const delta = focusScrollDelta(card.getBoundingClientRect(), list.getBoundingClientRect(), {
      viewportHeight: window.innerHeight,
      scrollTop: list.scrollTop,
      maxScroll: list.scrollHeight - list.clientHeight,
    });
    if (delta !== 0) list.scrollTop += delta;
  }, []);

  useEffect(() => {
    if (ring.focused === null) return;
    // Synchronous on purpose: a `requestAnimationFrame` here never fires on a page the compositor is
    // not driving (measured in headless Chromium), and the ring's own pass is synchronous too, so
    // this runs in the same commit.
    centreFocused();
    // Two moments the browser moves the list without the ring asking: the panel being re-laid out,
    // and the document coming back from the player (a new document, with the focus restored late).
    window.addEventListener('resize', centreFocused);
    window.addEventListener('pageshow', centreFocused);
    return () => {
      window.removeEventListener('resize', centreFocused);
      window.removeEventListener('pageshow', centreFocused);
    };
  }, [centreFocused, ring.focused, rows.length]);

  /* --- paint ---------------------------------------------------------------- */

  const backdrop = series === null ? null : (series.bannerImage ?? series.coverImage);
  const loading = detail.loading && series === null;
  const title = series?.titleRomaji ?? 'Série';
  const focusedChip = ring.focused?.row === CHIP_ROW ? chips[ring.focused.index] : null;
  // `Próximo: EP 8 · sexta, 13:53` — the device's own weekday and hour (S2, pedido 7).
  const nextEpisode = series === null ? null : nextEpisodeLabel(series);
  // The "Plex-like" info block: at most four genre chips and the score badge. Both are read-only
  // facts, so they are painted as plain list items and never registered as cards — the remote walks
  // the situation chips and the season, nothing else.
  const genres = series === null ? [] : genreChips(series.genres);
  const score = series === null ? null : scoreBadge(series.averageScore);

  return (
    <section
      className="tv-series"
      aria-label="Série na TV"
      data-tv-series
      data-removing={removingSeries ? 'true' : 'false'}
      ref={pageRef}
    >
      {/*
        The art is a control (T40 §1), not decoration: a click on the banner focuses and activates the
        still it belongs to. `aria-hidden` stays because the ring is the accessible control — the
        banner is a pointer shortcut for a mouse, never a second tab stop.
      */}
      <div
        className="tv-series-backdrop"
        aria-hidden="true"
        data-tv-banner
        onClick={activateFromBanner}
      >
        {backdrop === null ? null : (
          <img className="tv-series-backdrop-image" src={backdrop} alt="" data-tv-backdrop />
        )}
        <div className="tv-series-scrim" />
      </div>

      {/*
        The screen's only written instruction, gone (S2, pedido 2): a round arrow in the top-left
        corner is what a remote user reads as "back", and it is a stop of the ring like any other —
        OK on it, Escape and the webOS back key all land on the shelf.
      */}
      <button
        type="button"
        className="tv-series-back"
        data-tv-card
        data-tv-back
        data-card-id="back"
        data-focused={ring.isFocused(BACK_ROW, 0) ? 'true' : 'false'}
        tabIndex={-1}
        ref={ring.registerCard(BACK_ROW, 0)}
        onClick={leaveToLibrary}
        aria-label="Ir para a biblioteca"
      >
        <svg className="tv-series-back-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M14.5 4.5 7 12l7.5 7.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      <div className="tv-series-info">
        <p className="tv-series-eyebrow">
          {series === null
            ? 'Série'
            : [formatLabel(series.format), airingLabel(series.airingStatus)]
                .filter((part): part is string => part !== null)
                .join(' · ')}
        </p>
        <h1 className="tv-series-title">{title}</h1>
        {series === null ? null : <p className="tv-series-meta">{seriesMetaLine(series)}</p>}
        {nextEpisode === null ? null : (
          <p className="tv-series-next" data-tv-next>
            {nextEpisode}
          </p>
        )}

        {series === null || (genres.length === 0 && score === null) ? null : (
          <div className="tv-series-facts" data-tv-facts>
            {genres.length === 0 ? null : (
              <ul className="tv-series-genres" aria-label="Gêneros" data-tv-genres>
                {genres.map((genre) => (
                  <li className="tv-series-genre" key={genre} data-tv-genre>
                    {genre}
                  </li>
                ))}
              </ul>
            )}
            {score === null ? null : (
              <span className="tv-series-score" data-tv-score aria-label={`Nota ${score}`}>
                {score}
              </span>
            )}
          </div>
        )}

        {series === null ? null : <p className="tv-series-synopsis">{seriesSynopsis(series)}</p>}

        <div className="tv-series-chips" role="group" aria-label="Situação da série">
          {chips.map((chip, index) => (
            <button
              type="button"
              key={chip.key}
              className="tv-series-chip"
              data-tv-card
              data-chip-id={chip.key}
              data-active={chip.active ? 'true' : 'false'}
              data-focused={ring.isFocused(CHIP_ROW, index) ? 'true' : 'false'}
              tabIndex={-1}
              ref={ring.registerCard(CHIP_ROW, index)}
              onPointerDown={() => focusByPointer({ row: CHIP_ROW, index })}
              onClick={() => activateByPointer({ row: CHIP_ROW, index })}
              aria-pressed={chip.active}
              aria-label={chip.label}
            >
              <span className="tv-series-chip-label">{chip.label}</span>
            </button>
          ))}
        </div>

        <p className="tv-series-chip-hint" data-tv-chip-hint>
          {removeStopFocused
            ? confirmRemoveSeries
              ? 'tira a série agora; os arquivos ficam no disco — OK confirma'
              : 'tira a série da biblioteca; os arquivos ficam no disco'
            : (focusedChip?.description ?? 'escolha uma situação para o tracker')}
        </p>

        {/*
          The series' own destructive verb (T44), the last stop of the left column. It sits outside
          the `Situação da série` group on purpose: it is not a situation, and a screen reader must
          not announce it as one. The two-step question is painted here and on the button itself,
          because this screen has no modal and no mouse.
        */}
        {series === null ? null : (
          <div className="tv-series-removal" data-tv-removal-surface>
            <button
              type="button"
              className="tv-series-chip tv-series-remove"
              data-tv-card
              data-tv-remove-series
              data-focused={removeStopFocused ? 'true' : 'false'}
              data-remove-confirm={confirmRemoveSeries ? 'true' : 'false'}
              data-removing={removingSeries ? 'true' : 'false'}
              tabIndex={-1}
              ref={ring.registerCard(REMOVE_ROW, 0)}
              onPointerDown={() => focusByPointer({ row: REMOVE_ROW, index: 0 })}
              onClick={() => {
                focusByPointer({ row: REMOVE_ROW, index: 0 });
                askRemoveSeries();
              }}
              aria-label={confirmRemoveSeries ? 'Confirmar remoção' : 'Remover da biblioteca'}
            >
              {removingSeries
                ? 'Removendo…'
                : confirmRemoveSeries
                  ? 'Confirmar remoção'
                  : 'Remover da biblioteca'}
            </button>
          </div>
        )}

        {notice === null ? null : (
          <p className="tv-series-notice" role="alert">
            {notice}
          </p>
        )}

        {flash === null ? null : (
          <p className="tv-series-flash" role="status" data-tone="success">
            {flash}
          </p>
        )}
      </div>

      <section className="tv-series-episodes" aria-label="Episódios">
        <div className="tv-series-episodes-head">
          <h2 className="tv-series-episodes-heading">Episódios</h2>
          {/* The actions, in one line, the bullet doing the separating (S2, pedido 6). */}
          <p className="tv-series-legend" data-tv-legend>
            {EPISODE_ACTION_LEGEND}
          </p>
        </div>
        <ol className="tv-series-list" data-tv-shelf>
          {rows.map((row, index) => {
            const here = pending !== null && pending.key === row.key ? pending : null;
            const state = here === null ? null : here.message;
            const downloadFocused = isInsideDownload(row.key);
            const cancelFocused = isInsideCancel(row.key);
            const deleteFocused = isInsideDelete(row.key);
            const awaitingConfirm = confirmCancel === row.key;
            const awaitingDelete = confirmDelete === row.key;
            const cardLabel = [
              row.code,
              row.title,
              row.orb.label,
              row.note === null ? null : row.note,
            ]
              .filter((part): part is string => part !== null)
              .join(', ');
            return (
              <li key={row.key} className="tv-series-item-wrap">
                {/*
                  A `div` and not a `button`: the still now *contains* buttons (the `Baixar` icon and
                  the `Cancelar` action), and a button inside a button is markup no browser agrees on.
                  The ring only needs an element it can focus and paint, which is what `role="button"`
                  gives it.
                */}
                <div
                  className="tv-series-item"
                  role="button"
                  data-tv-card
                  data-card-id={row.key}
                  data-focused={ring.isFocused(EPISODE_ROW, index) ? 'true' : 'false'}
                  data-subfocus={
                    downloadFocused || cancelFocused || deleteFocused ? 'true' : 'false'
                  }
                  data-playable={row.playable ? 'true' : 'false'}
                  data-pending={here?.phase ?? 'none'}
                  aria-busy={here !== null && here.phase !== 'error'}
                  tabIndex={-1}
                  ref={ring.registerCard(EPISODE_ROW, index)}
                  onPointerDown={() => focusByPointer({ row: EPISODE_ROW, index })}
                  onClick={() => activateByPointer({ row: EPISODE_ROW, index })}
                  aria-label={cardLabel}
                >
                  <span className="tv-series-thumb">
                    {row.thumbUrl === null ? (
                      <span className="tv-series-thumb-fallback" aria-hidden="true">
                        {row.number}
                      </span>
                    ) : (
                      <img
                        className="tv-series-thumb-image"
                        src={row.thumbUrl}
                        alt=""
                        loading="lazy"
                        data-tv-thumb
                      />
                    )}
                    {row.percent === null ? null : (
                      <span
                        className="tv-series-thumb-bar"
                        style={{ width: `${row.percent}%` }}
                        data-tv-progress
                      />
                    )}
                  </span>

                  <span className="tv-series-item-body">
                    <span className="tv-series-item-code">{row.code}</span>
                    <span className="tv-series-item-title">{row.title}</span>
                    <span className="tv-series-item-meta">
                      {row.seal === null ? null : (
                        <span className="tv-series-seal" data-tone={row.seal.tone}>
                          {row.seal.label}
                        </span>
                      )}
                      {here !== null && here.phase !== 'error' ? (
                        <span className="tv-series-spinner" aria-hidden="true" />
                      ) : null}
                      {state !== null ? (
                        <span
                          className="tv-series-item-state"
                          data-tone={here?.phase === 'error' ? 'danger' : 'progress'}
                        >
                          {state}
                        </span>
                      ) : awaitingConfirm ? (
                        // The destructive half of T40 §5: a second OK is the confirmation, ← backs out.
                        <span className="tv-series-item-state" data-tone="danger" data-tv-confirm>
                          Cancelar o download? OK confirma
                        </span>
                      ) : awaitingDelete ? (
                        // T44: the same question for the file, on the row that owns it.
                        <span
                          className="tv-series-item-state"
                          data-tone="danger"
                          data-tv-delete-confirm
                        >
                          Excluir o arquivo? OK confirma
                        </span>
                      ) : row.upcoming ? (
                        // Not aired yet: a word, because a stopwatch alone does not say *why*.
                        <span className="tv-series-item-state" data-tone="soon" data-tv-soon>
                          Em breve
                        </span>
                      ) : row.note === null ? null : (
                        <span className="tv-series-item-state" data-tone="action">
                          {row.note}
                        </span>
                      )}
                    </span>
                  </span>

                  <EpisodeOrbView orb={row.orb} />

                  {row.downloadable && row.cancelItemId === null ? (
                    <button
                      type="button"
                      className="tv-series-download"
                      data-download-id={row.key}
                      data-download-focused={downloadFocused ? 'true' : 'false'}
                      tabIndex={-1}
                      onClick={(event) => {
                        event.stopPropagation();
                        void downloadOnly(row);
                      }}
                      // Only the ring standing on this still may move the emphasis into the icon
                      // (T40 §4): a focus that arrives from the browser or the pointer must not
                      // steal the selection the viewer made on the episode.
                      onFocus={() => {
                        if (ring.focused?.row === EPISODE_ROW && ringKey === row.key) {
                          setInDownload(row.key);
                        }
                      }}
                      aria-label={`Baixar ${row.code}`}
                    >
                      <DownloadGlyph />
                    </button>
                  ) : null}

                  {row.cancelItemId === null ? null : (
                    <button
                      type="button"
                      className="tv-series-cancel"
                      data-cancel-id={row.key}
                      data-cancel-confirm={awaitingConfirm ? 'true' : 'false'}
                      data-cancel-focused={cancelFocused ? 'true' : 'false'}
                      tabIndex={-1}
                      onClick={(event) => {
                        event.stopPropagation();
                        // The pointer gets the same two steps as the remote: ask, then do it.
                        if (awaitingConfirm) void cancelRow(row);
                        else askCancel(row);
                      }}
                      aria-label={`Cancelar ${row.code}`}
                    >
                      Cancelar
                    </button>
                  )}

                  {/*
                    T44: the episode's file, deletable from the sofa. The pill is the same shape as
                    `Cancelar` (one grammar: "this still has an action on the right"); its two ring
                    states are inline because the colour of a destructive pill is the only thing
                    this lane adds to the paint, and the stylesheet is not this task's to change.
                  */}
                  {row.hasFile ? (
                    <button
                      type="button"
                      className="tv-series-cancel"
                      data-delete-id={row.key}
                      data-delete-confirm={awaitingDelete ? 'true' : 'false'}
                      data-delete-focused={deleteFocused ? 'true' : 'false'}
                      tabIndex={-1}
                      onClick={(event) => {
                        event.stopPropagation();
                        if (awaitingDelete) void deleteRow(row);
                        else askDelete(row);
                      }}
                      onFocus={() => {
                        if (ring.focused?.row === EPISODE_ROW && ringKey === row.key) {
                          setInDelete(row.key);
                        }
                      }}
                      aria-label={`Excluir ${row.code}`}
                      style={
                        deleteFocused || awaitingDelete
                          ? {
                              borderColor: awaitingDelete
                                ? 'var(--danger, #ff6b6b)'
                                : 'var(--accent, #63a4ff)',
                              background: awaitingDelete
                                ? 'rgb(255 107 107 / 16%)'
                                : 'rgb(255 255 255 / 18%)',
                              opacity: 1,
                              ...(deleteFocused ? { transform: 'scale(1.06)' } : null),
                            }
                          : undefined
                      }
                    >
                      Excluir
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      </section>

      {detail.error === null ? null : (
        <p className="tv-series-status" role="alert">
          Não foi possível carregar a série: {detail.error.message}
        </p>
      )}

      {loading ? (
        <p className="tv-series-status" role="status">
          Carregando…
        </p>
      ) : null}

      {!loading && detail.error === null && backendReady && rows.length === 0 ? (
        <p className="tv-series-status" role="status">
          Esta série ainda não tem episódios.
        </p>
      ) : null}
    </section>
  );
}
