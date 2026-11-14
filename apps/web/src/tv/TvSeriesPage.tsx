import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { useParams } from 'react-router-dom';
import { toApiError } from '../api/client';
import { playerSrc, playerToken } from '../api/playback';
import type { PlaybackDTO } from '../api/types';
import { useApi } from '../state/useApi';
import {
  formatLabel,
  airingLabel,
  episodeCode,
  episodeKey,
  genreChips,
  initialEpisodeIndex,
  isPlayablePlayback,
  playerSessionUrl,
  playerSupportsTranslation,
  playerUrlWith,
  progressLabel,
  progressPercent,
  progressReportUrl,
  TV_SERIES_LIST_SELECTOR,
  focusScrollDelta,
  scoreBadge,
  seriesMetaLine,
  seriesSynopsis,
  situationFlags,
  situationOf,
  subtitlePreference,
  subtitleSeal,
  watchPollVerdict,
  WATCH_POLL_INTERVAL_MS,
  SERIES_SITUATIONS,
} from './seriesNavigation';
import type { SeriesSituation } from './seriesNavigation';
import { useTvFocus } from './useTvFocus';
import type { TvFocus } from './useTvFocus';
import { tvNavigation } from './tvNavigation';
import { tvFocusMemory, tvSeriesFocus } from './tvFocusMemory';
import {
  fetchDownloadSnapshot,
  fetchEpisodePlayback,
  fetchTvSeries,
  patchTracking,
  watchEpisode,
} from './tvSeriesApi';
import type { TvEpisode, TvEpisodeProgress, TvSeriesDetail, TrackingFlags } from './tvSeriesApi';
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
 *    `POST …/watch`, with a spinner on the item until the answer's playback is playable, and a 4 s
 *    poll of the download (2 min budget) while the torrent finds peers. The player's own \"Aguardando
 *    dados\" overlay is deliberately not duplicated.
 * 4. **The player is a whole page** (`location.href`), never the desktop's modal: remote keys do not
 *    cross an iframe. The URL carries `&report=` so the tracker learns where playback stopped, plus
 *    `&translate=1` while the automatic PT-BR subtitle is on.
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
  /** The built player URL; `null` when there is nothing to open. */
  playerUrl: string | null;
  /** The api's progress row for this episode, verbatim (`null` when never started). */
  progress: TvEpisodeProgress | null;
  /** `assistido` / `faltam 12 min`, from the api's `progress`. */
  stateLabel: string | null;
  /** 0–100 of the still's progress bar. */
  percent: number | null;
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
export function episodeRow(episode: TvEpisode, playback: PlaybackDTO | null): TvEpisodeRow {
  const playable = isPlayablePlayback(playback);
  const playerUrl = playable ? playerSrc(playback) : null;
  const aired = episode.aired === true;
  const known = episode.id !== null;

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
    canWatchNow: !playable && aired && known,
    playerUrl,
    progress: episode.progress,
    stateLabel: playable ? progressLabel(episode.progress) : null,
    percent: playable ? progressPercent(episode.progress) : null,
    seal: playable ? subtitleSeal(playback?.subtitle?.state ?? null) : null,
    note: playable ? null : !aired ? 'ainda não foi ao ar' : playedReason(episode, playback),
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

/** Which column of the screen a stop is on, in the order the JSX renders them. */
const CHIP_ROW = 0;
const EPISODE_ROW = 1;
const EPISODE_AXES = ['horizontal', 'vertical'] as const;

export function TvSeriesPage(): ReactElement {
  const { id } = useParams<{ id: string }>();
  const seriesId = Number(id);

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

  const rows = useMemo<TvEpisodeRow[]>(
    () =>
      episodes.map((episode) =>
        episodeRow(episode, episode.id === null ? null : (playbacks[episode.id] ?? null)),
      ),
    [episodes, playbacks],
  );

  const chips = useMemo<TvChip[]>(
    () => seriesChips(liveTracking, subtitleOn),
    [liveTracking, subtitleOn],
  );

  /* --- playing -------------------------------------------------------------- */

  const [pending, setPending] = useState<PendingState | null>(null);
  const alive = useRef(true);
  const pollTimer = useRef<number | null>(null);
  const stopPolling = useCallback((): void => {
    if (pollTimer.current !== null) {
      window.clearTimeout(pollTimer.current);
      pollTimer.current = null;
    }
  }, []);
  useEffect(
    () => () => {
      alive.current = false;
      stopPolling();
    },
    [stopPolling],
  );

  /**
   * Leaves for the player, whole page. The stop is written first because the return is a new
   * document (`tvFocusMemory`), and the report URL is what makes the tracker's progress real.
   */
  const openPlayer = useCallback(
    (row: TvEpisodeRow, playback: PlaybackDTO | null): void => {
      const base = playback === null ? row.playerUrl : playerSrc(playback);
      if (base === null) return;
      const url = playerUrlWith(base, {
        reportUrl: progressReportUrl(window.location.origin, row.episodeId),
        translate: subtitleOn,
      });
      stopPolling();
      setPending(null);
      tvFocusMemory.remember(tvSeriesFocus(seriesId), row.key);
      tvNavigation.open(url);
    },
    [seriesId, stopPolling, subtitleOn],
  );

  /** One poll: the download's own verdict first (a failure must stop the spinner), then playback. */
  const pollOnce = useCallback(
    async (row: TvEpisodeRow, startedAt: number): Promise<void> => {
      const snapshot = await fetchDownloadSnapshot(seriesId, row.season, row.number).catch(
        () => null,
      );
      if (!alive.current) return;

      const verdict = watchPollVerdict(snapshot, Date.now() - startedAt);
      if (verdict === 'failed') {
        setPending({
          key: row.key,
          phase: 'error',
          message: 'o player não liberou a tempo',
        });
        return;
      }

      if (row.episodeId !== null) {
        const playback = await fetchEpisodePlayback(row.episodeId);
        if (!alive.current) return;
        if (isPlayablePlayback(playback)) {
          openPlayer(row, playback);
          return;
        }
      }

      pollTimer.current = window.setTimeout(() => {
        void pollOnce(row, startedAt);
      }, WATCH_POLL_INTERVAL_MS);
    },
    [openPlayer, seriesId],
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
        void pollOnce(row, Date.now());
      } catch (reason: unknown) {
        if (!alive.current) return;
        setPending({
          key: row.key,
          phase: 'error',
          message:
            toApiError(reason).code === 'no_release'
              ? 'nenhum release disponível'
              : 'não foi possível preparar o player',
        });
      }
    },
    [openPlayer, pollOnce, seriesId, stopPolling],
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

  const activate = useCallback(
    (focus: TvFocus): void => {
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
      if (row.playable) {
        openPlayer(row, row.episodeId === null ? null : (playbacks[row.episodeId] ?? null));
        return;
      }
      if (row.canWatchNow) void startWatch(row);
    },
    [applySituation, chips, openPlayer, playbacks, rows, startWatch, toggleSubtitle],
  );

  const ring = useTvFocus({
    rows: [chips.length, rows.length],
    layout: 'columns',
    axes: EPISODE_AXES,
    enabled: detail.error === null && rows.length > 0,
    initial,
    onActivate: activate,
    onBack: () => tvNavigation.back(),
  });

  /**
   * Keep the focused episode whole on screen.
   *
   * The focus engine already scrolls the season, but its landing is arithmetic on `offsetTop`, and
   * that offset is measured from the *positioned column* — the "Episódios" heading included — not
   * from the scroller: measured at 1920×1080, a stop near the top of the season landed ~53px above
   * the list's top edge, so EP1 and its neighbours came out cut at the top. A mouse wheel fixes that
   * on a desktop; a remote cannot, which is why this pass exists.
   *
   * It runs after the ring's own pass (the hook's effect is declared before this one), measures what
   * the viewer really sees (`getBoundingClientRect`, transform included) and corrects the list by
   * the delta `focusScrollDelta` answers — zero when the card is already whole, so the list never
   * drifts under the remote. The panel's own height caps the band: the screen is `position: fixed`
   * with `overflow: hidden`, so anything below it is clipped rather than scrollable.
   */
  const pageRef = useRef<HTMLElement | null>(null);
  const keepFocusedWhole = useCallback((): void => {
    const list = pageRef.current?.querySelector<HTMLElement>(TV_SERIES_LIST_SELECTOR);
    const card = list?.querySelector<HTMLElement>('[data-focused="true"]');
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
    // not driving (measured in headless Chromium), and the ring's own scroll — the one being
    // corrected — is synchronous too, so this runs right after it in the same commit.
    keepFocusedWhole();
    // Two moments the browser moves the list without the ring asking: the panel being re-laid out,
    // and the document coming back from the player (a new document, with the focus restored late).
    window.addEventListener('resize', keepFocusedWhole);
    window.addEventListener('pageshow', keepFocusedWhole);
    return () => {
      window.removeEventListener('resize', keepFocusedWhole);
      window.removeEventListener('pageshow', keepFocusedWhole);
    };
  }, [keepFocusedWhole, ring.focused, rows.length]);

  /* --- paint ---------------------------------------------------------------- */

  const backdrop = series === null ? null : (series.bannerImage ?? series.coverImage);
  const loading = detail.loading && series === null;
  const title = series?.titleRomaji ?? 'Série';
  const focusedChip = ring.focused?.row === CHIP_ROW ? chips[ring.focused.index] : null;
  // The "Plex-like" info block: at most four genre chips and the score badge. Both are read-only
  // facts, so they are painted as plain list items and never registered as cards — the remote walks
  // the situation chips and the season, nothing else.
  const genres = series === null ? [] : genreChips(series.genres);
  const score = series === null ? null : scoreBadge(series.averageScore);

  return (
    <section className="tv-series" aria-label="Série na TV" data-tv-series ref={pageRef}>
      <div className="tv-series-backdrop" aria-hidden="true">
        {backdrop === null ? null : (
          <img className="tv-series-backdrop-image" src={backdrop} alt="" data-tv-backdrop />
        )}
        <div className="tv-series-scrim" />
      </div>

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
              onClick={() => activate({ row: CHIP_ROW, index })}
              aria-pressed={chip.active}
              aria-label={chip.label}
            >
              <span className="tv-series-chip-label">{chip.label}</span>
            </button>
          ))}
        </div>

        <p className="tv-series-chip-hint" data-tv-chip-hint>
          {focusedChip?.description ?? 'escolha uma situação para o tracker'}
        </p>

        {notice === null ? null : (
          <p className="tv-series-notice" role="alert">
            {notice}
          </p>
        )}

        <p className="tv-series-hint">
          ↑↓ episódios · ←→ informações · OK assistir · Voltar para a estante
        </p>
      </div>

      <section className="tv-series-episodes" aria-label="Episódios">
        <h2 className="tv-series-episodes-heading">Episódios</h2>
        <ol className="tv-series-list" data-tv-shelf>
          {rows.map((row, index) => {
            const here = pending !== null && pending.key === row.key ? pending : null;
            const state = here === null ? null : here.message;
            return (
              <li key={row.key} className="tv-series-item-wrap">
                <button
                  type="button"
                  className="tv-series-item"
                  data-tv-card
                  data-card-id={row.key}
                  data-focused={ring.isFocused(EPISODE_ROW, index) ? 'true' : 'false'}
                  data-playable={row.playable ? 'true' : 'false'}
                  data-pending={here?.phase ?? 'none'}
                  aria-busy={here !== null && here.phase !== 'error'}
                  tabIndex={-1}
                  ref={ring.registerCard(EPISODE_ROW, index)}
                  onClick={() => activate({ row: EPISODE_ROW, index })}
                  aria-label={`${row.code}, ${row.title}${row.stateLabel === null ? '' : `, ${row.stateLabel}`}`}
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
                          data-tone={
                            here?.phase === 'error'
                              ? 'danger'
                              : row.playable
                                ? 'progress'
                                : 'action'
                          }
                        >
                          {state}
                        </span>
                      ) : row.playable ? (
                        <span className="tv-series-item-state" data-tone="progress">
                          {row.stateLabel ?? 'não iniciado'}
                        </span>
                      ) : row.note === null ? null : (
                        <span className="tv-series-item-state" data-tone="action">
                          {row.note}
                        </span>
                      )}
                    </span>
                  </span>
                </button>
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
