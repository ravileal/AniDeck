import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactElement } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { toApiError } from '../api/client';
import { canCancel } from '../api/queue';
import { indexProgress, openQueueStream } from '../api/queueStream';
import { playerSrc } from '../api/playback';
import { confirmEpisodeRemoval, awaitEpisodeAction, downloadPercentFor } from '../api/series';
import type { EpisodeRemovalBlocker } from '../api/series';
import type { PlaybackDTO, QueueItemDTO, TorrentProgressDTO } from '../api/types';
import { playbackTarget } from '../player/playbackTarget';
import { useApi } from '../state/useApi';
import {
  formatLabel,
  followSubfocus,
  subfocusVerbs,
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
  playerLabel,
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
  watchFailureReason,
  watchPollVerdict,
  watchStartNotice,
  WATCH_FALLBACK_POLL_MS,
  WATCH_POLL_TIMEOUT_MS,
  WATCH_TIMEOUT_MESSAGE,
  SERIES_SITUATIONS,
} from './seriesNavigation';
import type { EpisodeOrb, EpisodeVerb, SeriesSituation } from './seriesNavigation';
import { useTvFocus } from './useTvFocus';
import type { TvFocus, TvStopMap } from './useTvFocus';
import { tvFocusMemory, tvSeriesFocus } from './tvFocusMemory';
import { tvPlayState } from './tvPlayState';
import { DELETE_ARM_MS, REMOVAL_MS, UndoToast, useUndoWindow } from '../components/undo';
import type { UndoNotice } from '../components/undo';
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
import {
  hasLiveDownload,
  mergePlaybackAnswers,
  playbackFor,
  playbackForId,
  playbackIdentities,
} from './episodePlayback';
import type { PlaybackAnswer, PlaybackEntry } from './episodePlayback';
import './tvSeries.css';

/**
 * `/tv/series/:id` — one series on the television, laid out like a media server (T37 F5, S4).
 *
 * The whole screen is two columns over the series' own art: the banner (or, when AniList has none,
 * the cover) fills the panel behind a blur and a scrim, the left column carries the title, the facts,
 * the genre chips with the score badge, a paragraph and the situation chips, and the right column is
 * the season as a vertical list of stills the ring walks.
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
 * T44 made the screen able to delete, from the sofa, both things the user asked about: the episode
 * file (the trash icon on a still that has one, `→` then OK) and the series itself (the last stop of
 * the left column). T54 removed the question in words and answered with a toast. T64 brought the
 * question back — where it belongs: **on the button**. The first OK arms the trash (danger ring, the
 * glyph turns into a check) for {@link DELETE_ARM_MS}; the second one deletes. While the write runs
 * the still stays exactly where it is, the button wears a spinner in its own border and the row
 * answers no play, download or cancel. The card only leaves once the *api* says the file, the
 * progress and the player session are gone (`confirmEpisodeRemoval`); until then the screen does not
 * decide on its own, which is what made a deleted episode still playable while the card blinked out
 * and back.
 */

/** How the last "assistir enquanto baixa" went, for the item that asked. */
interface PendingState {
  key: string;
  phase: 'queuing' | 'waiting' | 'error';
  message: string;
  /**
   * The sentence under `message` (T53): the reason the shared failure table carries, so a 409 that
   * names a blocklist reason or a busy queue prints *that* instead of one blanket sentence.
   */
  detail?: string | null;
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
  /** `true` when the api's playback can be opened right now, **and** there is something behind it. */
  playable: boolean;
  /**
   * The actions the card offers, as data: `play` (the still's own OK), `download` (`Baixar`),
   * `cancel` (`Cancelar`) and `delete` (`Excluir`). One of `download`/`cancel` at most, because they
   * share the same box on the row. Empty means the card explains itself instead (Onda 0).
   */
  controls: readonly EpisodeControl[];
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
 * One action a card can offer. `play` is the still's own OK (it needs no button of its own), the
 * other three are the boxes on the right of the row.
 */
export type EpisodeControl = 'play' | 'download' | 'cancel' | 'delete';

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
  const hasFile = episode.hasFile === true;
  /*
   * Onda 0: the api's answer alone does not make an episode playable. A file that is gone cannot be
   * served, and a settled download is not a source — only one still on its way is, because that is
   * "assistir enquanto baixa". Without that second condition the stale answer of a deleted episode
   * painted a `play` the player could not honour *and* took `Baixar` away (a row that is playable is
   * never downloadable), which is the card the user saw with no button at all.
   */
  const playable = isPlayablePlayback(playback) && (hasFile || hasLiveDownload(episode));
  const playerUrl = playable ? playerSrc(playback) : null;
  const aired = episode.aired === true;
  const known = episode.id !== null;
  const upcoming = isUpcoming(episode.airDate, now);
  const download = episode.download ?? null;
  // T53: the covering row is only "busy" while it is a download the queue would still let the
  // viewer cancel — `imported`/`importing` are settled and must not paint the row as in flight.
  //
  // Onda 0: `Cancelar` no longer requires the row to be *unplayable*. The six fileless rows measured
  // on the live TV answer `mode:"live"` (the player streams the torrent while the translation is
  // pending import): they are playable and a download is really in flight, and the old
  // `!playable` test took the only button of those rows away. A settled row still offers no cancel,
  // because `canCancel` is the queue's own predicate.
  const cancelItemId = download !== null && canCancel(download.state) ? download.queueItemId : null;
  const downloading = cancelItemId !== null;
  /** Aired, persisted and not playable yet: the row has something to queue or to watch as it lands. */
  const actionable = !playable && aired && known && !upcoming;

  /*
   * The card's verbs, decided once. `download` and `cancel` share one box, so they are exclusive; the
   * trash is the file's own verb. A card with none of them is not silent: `note` below is non-null
   * whenever the row has no action (T74's rule, restated for the rows that used to render nothing).
   */
  const controls: EpisodeControl[] = [];
  if (playable) controls.push('play');
  // The right-hand box: `Cancelar` wins over `Baixar` because the same episode cannot be both queued
  // and not queued. `Baixar` is the action of a row with nothing in flight.
  if (cancelItemId !== null) controls.push('cancel');
  else if (actionable) controls.push('download');
  if (hasFile) controls.push('delete');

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
    controls,
    canWatchNow: actionable,
    downloadable: actionable,
    upcoming,
    hasFile,
    playerUrl,
    progress: episode.progress,
    stateLabel: playable ? progressLabel(episode.progress) : null,
    // A playable episode has its file: there is nothing in flight left to cancel.
    cancelItemId,
    percent: playable ? progressPercent(episode.progress) : null,
    orb: episodeOrb({ airDate: episode.airDate, progress: episode.progress, now }),
    // T46 §2: a still with a file says "ready to watch"; "ao vivo" is only for an episode that is
    // not downloaded, where the track really is a live translation.
    seal: stillSeal({
      hasFile,
      playable,
      subtitle: playback?.subtitle?.state ?? null,
    }),
    note:
      playable || upcoming
        ? null
        : !aired
          ? 'ainda não foi ao ar'
          : downloading
            ? 'Baixando…'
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

/** One chip of the left column: a situation for the tracker. */
export interface TvChip {
  key: string;
  label: string;
  active: boolean;
  description: string;
}

/**
 * The chips, in ring order: the three situations.
 *
 * There is no subtitle chip: the player derives the track from the file itself (a pt-BR track is
 * played and nothing is translated over it; a file without one gets the automatic rendition while
 * it downloads), so there is no preference left for the viewer to toggle here.
 */
export function seriesChips(tracking: { monitored: boolean; autoDownload: boolean }): TvChip[] {
  const active = situationOf(tracking);
  return SERIES_SITUATIONS.map((chip) => ({
    key: `situation:${chip.id}`,
    label: chip.label,
    active: chip.id === active,
    description: chip.description,
  }));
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
 * T64 adds the fifth face on top of the same control: while the episode is downloading, the circle
 * keeps the play glyph and its ring becomes the **download share** (`downloadPercent`, pushed by the
 * queue stream). The still still opens the player — watching while it downloads is the point — and
 * the number is spoken, never printed as a second line on the row.
 *
 * The fill is a CSS custom property (`--tv-ring`) and the stylesheet turns it into a
 * `conic-gradient`, so the number is the only thing React knows and the arc is the paint's business.
 */
function EpisodeOrbView({
  orb,
  downloadPercent = null,
}: {
  orb: EpisodeOrb;
  downloadPercent?: number | null;
}): ReactElement {
  const downloading = downloadPercent !== null;
  const percent = downloading ? downloadPercent : orb.percent;
  const label = downloading ? `Assistir enquanto baixa · ${downloadPercent}%` : orb.label;
  return (
    <span
      className="tv-series-orb"
      data-tv-orb={downloading ? 'download' : orb.variant}
      data-ring-percent={String(percent)}
      data-partial={orb.partial ? 'true' : 'false'}
      style={{ ['--tv-ring']: String(percent) } as CSSProperties}
      title={label}
      aria-label={downloading ? label : undefined}
      aria-hidden={downloading ? undefined : 'true'}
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
 * The `Excluir` icon inside a still (T54).
 *
 * The label is gone: a trash can is what the verb looks like everywhere else on a television, and
 * the words it used to print live in `aria-label`/`title` now, naming the episode *and* the series.
 * The same glyph the desktop row draws, so one verb has one shape on both surfaces.
 */
function DeleteGlyph(): ReactElement {
  return (
    <svg className="tv-series-delete-glyph" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M4.5 7h15M9.5 7V4.8h5V7M7 7l.9 12.2h8.2L17 7M10.2 10.5v5.2M13.8 10.5v5.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * The armed trash (T64): the same control after the first OK. A check is the one glyph that says
 * "yes, this" without a word, and the stylesheet turns the ring danger — the only red state on the
 * screen, because it is the only one where a second press destroys something.
 */
function ConfirmGlyph(): ReactElement {
  return (
    <svg className="tv-series-delete-glyph" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M5 12.5 10 17.5 19 7"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * The `Cancelar` icon inside a still (T64): a stop sign, in the same 46px box as the trash, because
 * the two are the same kind of control — a verb that belongs to the still and never a word on the row.
 */
function StopGlyph(): ReactElement {
  return (
    <svg className="tv-series-cancel-glyph" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="8.4" fill="none" stroke="currentColor" strokeWidth="1.9" />
      <path
        d="M8.6 15.4 15.4 8.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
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
 * How long a removal takes to leave (T46 §6, shared with the toast since T54). The DELETE runs in
 * parallel; the route change waits for the animation so the viewer sees the item leave instead of the
 * screen blinking away.
 */
export const REMOVAL_ANIMATION_MS = REMOVAL_MS;

/** The armed window is the shared one (T64): `DELETE_ARM_MS` in `components/undo`. */
export { DELETE_ARM_MS };

/** Per-episode download share, keyed by the still's key (`null` entry: not known yet). */
type PercentMap = ReadonlyMap<string, number>;

const NO_PERCENTS: PercentMap = new Map();

/**
 * The download share of every in-flight episode on the screen, from the queue the api pushes (T64).
 *
 * The stream is opened only while something is really downloading: a series screen with nothing in
 * flight costs no connection, which is the same rule the "assistir enquanto baixa" wait follows. Both
 * frames are needed and both are already on the wire — `queue` for the rows (their `source.infoHash`
 * names the torrent), `download.progress` for Transmission's percentage — so nothing here polls and
 * no second request is invented. `downloadPercentFor` owns the join; this hook only keeps the last
 * frame of each kind.
 */
function useDownloadPercents(
  seriesId: number,
  rows: readonly TvEpisodeRow[],
  enabled: boolean,
): PercentMap {
  const [percents, setPercents] = useState<PercentMap>(NO_PERCENTS);

  // The latest frame of each kind, and the latest rows: a frame only carries one half of the join.
  const rowsRef = useRef<readonly TvEpisodeRow[]>(rows);
  rowsRef.current = rows;
  const queueRef = useRef<readonly QueueItemDTO[]>([]);
  const torrentsRef = useRef<ReadonlyMap<string, TorrentProgressDTO>>(new Map());

  const recompute = useCallback(
    (alive: () => boolean): void => {
      const next = new Map<string, number>();
      for (const row of rowsRef.current) {
        if (row.cancelItemId === null) continue;
        const percent = downloadPercentFor(queueRef.current, torrentsRef.current, {
          seriesId,
          season: row.season,
          number: row.number,
        });
        if (percent !== null) next.set(row.key, percent);
      }
      if (!alive()) return;
      setPercents((current) =>
        current.size === next.size && [...next].every(([key, value]) => current.get(key) === value)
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
      setPercents(NO_PERCENTS);
      return;
    }

    let mounted = true;
    const alive = (): boolean => mounted;
    const close = openQueueStream({
      onQueue: (snapshot) => {
        if (!mounted) return;
        queueRef.current = snapshot.items;
        recompute(alive);
      },
      onProgress: (envelope) => {
        if (!mounted) return;
        torrentsRef.current = indexProgress(envelope.payload.torrents);
        recompute(alive);
      },
    });

    return () => {
      mounted = false;
      close();
    };
  }, [enabled, recompute]);

  // A row that starts downloading after the subscription is up has no frame of its own yet.
  useEffect(() => {
    if (enabled) recompute(() => true);
  }, [enabled, recompute, rows]);

  return percents;
}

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

/**
 * Why a removal did not finish, in the viewer's words (T64, T67).
 *
 * One sentence per reason the api can give, because a blanket "não foi possível" hides the only
 * thing that differs between them: a file the server still reports, a progress row left behind, a
 * player that still serves the deleted episode, or a read that never came back.
 */
const removalNotice = (reason: EpisodeRemovalBlocker): string => {
  switch (reason) {
    case 'file_still_there':
      return 'A remoção não terminou: o servidor ainda reporta o arquivo deste episódio.';
    case 'progress_still_there':
      return 'A remoção não terminou: o progresso deste episódio ainda está gravado no servidor.';
    case 'player_still_plays':
      return 'A remoção não terminou: o player ainda consegue abrir este episódio.';
    default:
      return 'Não foi possível confirmar a remoção: o servidor não respondeu.';
  }
};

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
  const { reload, refresh: refreshDetail } = detail;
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

  /*
   * Onda 0: the cache is keyed by what identifies the answer, not by the episode id — `episodeId`,
   * `hasFile` and the queue row the answer was built from (`episodePlaybackKey`). The page used to
   * keep every answer it had ever read, so an episode whose file was deleted by another client hours
   * later kept the `playable` it had before the delete until the document was reloaded: a card with
   * no `Baixar`, no `Excluir` and no reason. The identity changes → the old answer stops applying, on
   * the next read, with no reload.
   */
  const playbackIds = useMemo(() => playbackIdentities(episodes), [episodes]);
  const playbackKey = useMemo(() => [...playbackIds.values()].join(','), [playbackIds]);
  const [playbacks, setPlaybacks] = useState<Readonly<Record<number, PlaybackEntry>>>({});
  const [answeredKey, setAnsweredKey] = useState<string | null>(null);
  /** The same answers, for the removal's settle loop (T67): it runs outside a render of its own. */
  const playbacksRef = useRef(playbacks);
  playbacksRef.current = playbacks;
  /** The identities of the render the read started in, for the merge that lands after it. */
  const playbackIdsRef = useRef(playbackIds);
  playbackIdsRef.current = playbackIds;

  useEffect(() => {
    if (playbackKey === '') return;
    let active = true;
    const controller = new AbortController();

    void Promise.all(
      playbackKey.split(',').map(async (key): Promise<PlaybackAnswer> => {
        const episodeId = Number(key.split(':')[0]);
        try {
          return {
            episodeId,
            key,
            playback: await fetchEpisodePlayback(episodeId, { signal: controller.signal }),
          };
        } catch {
          return { episodeId, key, playback: null };
        }
      }),
    ).then((answers) => {
      if (!active) return;
      /*
       * T74: the answer is merged into what the screen already knew, never substituted for it.
       * Removing an episode changes the season, so this read runs again during a removal; a still
       * whose read failed here answered `null`, and replacing the map with it dropped every other
       * still of the season at once — the list that "looked like nothing was downloaded".
       *
       * Onda 0: "keep the last answer" now has a boundary — the answer is kept while the episode it
       * was read for still has the same identity. A row that lost its file is a different question,
       * so its old answer is dropped here instead of being painted over the new truth.
       */
      setPlaybacks((current) => mergePlaybackAnswers(current, answers, playbackIdsRef.current));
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

  /* --- the rows ------------------------------------------------------------- */

  const rows = useMemo<TvEpisodeRow[]>(() => {
    // One clock for the whole list: two rows must not disagree about "now" by a millisecond, and
    // `airDate > now` is what decides `Em breve` (S2, pedido 4).
    const now = Date.now();
    return episodes.map((episode) => episodeRow(episode, playbackFor(playbacks, episode), now));
  }, [episodes, playbacks]);

  const chips = useMemo<TvChip[]>(() => seriesChips(liveTracking), [liveTracking]);

  /**
   * T64: the download share of the stills, from the queue stream. The subscription only exists while
   * something on this screen is really downloading; `downloadPercentFor` decides which pushed row is
   * an episode's own, so a season pack that covers twelve stills fills twelve rings.
   */
  const anyDownloading = useMemo(() => rows.some((row) => row.cancelItemId !== null), [rows]);
  const downloadPercents = useDownloadPercents(seriesId, rows, anyDownloading);

  /* --- playing -------------------------------------------------------------- */

  const [pending, setPending] = useState<PendingState | null>(null);
  const alive = useRef(true);
  /**
   * The row whose removal owns it right now (T67), readable from callbacks defined above the state
   * that holds it: while it is set, that episode answers no verb at all — play, download, cancel and
   * a second delete are ignored instead of being sent against a file the api is unlinking.
   */
  const removingRef = useRef<string | null>(null);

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
  /**
   * The screen is alive while it is mounted. The flag is set on **every** mount, not only on the
   * first: React (StrictMode, and any re-mount of the same document) runs the cleanup once without
   * unmounting the screen for good, and a flag left `false` by that pass quietly turned every async
   * continuation of this screen — the watch wait, a download, a removal — into a no-op.
   */
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      stopPolling();
    };
  }, [stopPolling]);

  /**
   * Opens the player — **in this app**, on its own route (T38).
   *
   * What used to be here was `location.href = playerUrlWith(...)`: a whole-page navigation to the
   * player's own origin, with deep-link params appended, and a fresh document on the way back. The
   * player is now a library the app mounts, so the answer travels through the router as
   * `state` and the return trip is a route, not a browser gesture. The stop is still written first,
   * because the series screen is re-entered (and re-reads the season) when the player closes.
   *
   * Only a playback whose target is mountable leaves the screen: an answer with neither a hash+index
   * nor a local ref is not something the library can open.
   */
  const openPlayer = useCallback(
    (row: TvEpisodeRow, playback: PlaybackDTO | null): void => {
      const answer = playback ?? playbackForId(playbacks, playbackIds, row.episodeId);
      if (answer === null || playbackTarget(answer) === null) return;
      stopPolling();
      setPending(null);
      tvFocusMemory.remember(tvSeriesFocus(seriesId), row.key);
      navigate('/tv/play', {
        state: tvPlayState({
          playback: answer,
          title: playerLabel(row.season, row.number, series?.titleRomaji ?? null),
          seriesId: Number.isSafeInteger(seriesId) && seriesId > 0 ? seriesId : null,
          episodeId: row.episodeId,
          // No subtitle preference travels: the player derives the track from the file, and the
          // answer's own `playback.subtitle` is the verdict the screen already shows (T40 §7).
        }),
      });
    },
    [navigate, playbacks, series?.titleRomaji, seriesId, stopPolling],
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
      // T67: a removal owns the episode — an OK here is ignored, never sent as a download of the
      // file that is being unlinked.
      if (removingRef.current === row.key) return;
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
        const notice = watchStartNotice(error.status, error.code, error.message);
        setPending({
          key: row.key,
          phase: 'error',
          message: notice.title,
          detail: notice.description,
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
  /**
   * The row whose trash is **armed** (T64): the first OK asked for the removal on the button itself,
   * and the second one inside {@link DELETE_ARM_MS} does it. `null` is the plain trash.
   */
  const [armedDelete, setArmedDelete] = useState<string | null>(null);
  /**
   * The row whose file is being deleted right now (T64): the write, the proof and the read that
   * paints the answer. The still stays exactly where it is — the complaint was a card that vanished
   * and came back — and, until the api confirms **and this screen has read the answer it paints**,
   * the row answers no play, download or cancel (T67).
   *
   * T70: this is only the first half of the removal. The undo window that follows is the second
   * half, and it is not a state of its own any more — see {@link removalKey}.
   */
  const [removingDelete, setRemovingDelete] = useState<string | null>(null);
  /**
   * T70: the row whose undo window is open. The window no longer takes the row out of the flow, so
   * this is not a way of hiding anything: it is the second half of the removal, and it decides both
   * the undo band on the card and the guarded verbs below.
   */
  const undoKeyRef = useRef<string | null>(null);
  /** The armed window's one timer; a second arm replaces it instead of stacking. */
  const armTimer = useRef<number | null>(null);
  /** The removal write is in flight; a second press must not send another DELETE. */
  const [removingSeries, setRemovingSeries] = useState(false);

  /**
   * The row that just lost its file, kept for the undo: `Desfazer` is a download, so the undo needs
   * the season and the number the toast only carries as a sentence.
   */
  const removed = useRef<TvEpisodeRow | null>(null);

  /**
   * The undo window (T54): open *after* the DELETE, closed by `Desfazer` or by the 5 s running out.
   *
   * Both endings re-read the season, because both change what the api says about the episode: an
   * undone removal queues the download again, and an expired one leaves the row in its honest
   * "sem arquivo" shape.
   *
   * T70 changes what the window *means* on the television: it no longer hides the row. The card
   * keeps its place and its removal ring until this window closes, and the undo is an affordance on
   * the card itself (`data-undo` plus the band in the row) next to the toast. Because the removal
   * ends exactly when the window ends, the `Desfazer` path re-reads the season *before* it resolves:
   * the frame that drops the loading is the frame that paints the queued download.
   */
  const undo = useUndoWindow({
    onUndo: async (notice: UndoNotice): Promise<void> => {
      const row =
        removed.current !== null && removed.current.key === notice.key ? removed.current : null;
      if (row === null) throw new Error('este episódio não está mais na temporada');
      try {
        await watchEpisode(seriesId, row.season, row.number);
      } catch (reason: unknown) {
        throw new Error(toApiError(reason).message);
      }
      if (!alive.current) return;
      removed.current = null;
      // The queued download is painted before the removal ends, so `Baixar` never comes back
      // enabled over an episode that is already downloading (T70).
      await refreshDetail();
      if (!alive.current) return;
      setFlash(`Baixando ${row.code} de novo`);
    },
    onExpire: (notice: UndoNotice): void => {
      if (removed.current?.key === notice.key) removed.current = null;
      if (!alive.current) return;
      // No undo: the file is gone and the api is the one that says so. The row comes back as
      // "pronto para baixar", not as the downloaded copy the viewer just deleted.
      reload();
    },
  });

  /**
   * T70: **one** removal, one key, no gaps — from the press to the moment the episode is
   * downloadable again.
   *
   * The write owns the first half (`removingDelete`, ended on the read that paints the answer, T67)
   * and the undo window owns the second. They are joined here instead of being two flags that the
   * screen could leave disagreeing: while either is up the card keeps its place and its paint, the
   * trash keeps its ring, the row answers nothing but the undo, and `Baixar` is off. The moment the
   * window closes this expression falls back to `null`, in the same commit that re-enables the verb
   * — which is the acceptance criterion in one line.
   */
  const undoKey = undo.notice?.key ?? null;
  const removalKey = removingDelete ?? undoKey;
  removingRef.current = removalKey;
  undoKeyRef.current = undoKey;

  /**
   * T81: the sub-focus follows the control, whatever the swap.
   *
   * T80 stated the rule for one control — the trash — after the viewer walked into it and the end of
   * the removal unmounted it. The same shape was left in the other two swaps of the same corner:
   * `Baixar` turns into `Cancelar` when the queue accepts the download, `Cancelar` turns back into
   * `Baixar` when the download is dropped, and in both the sub-focus stayed on a state whose button
   * was no longer painted — `data-subfocus="true"` on the row, `→` swallowed by the capture handler
   * and OK running the verb of a control the viewer could not see.
   *
   * So the rule is not about the trash any more, it is about the slot (see `followSubfocus`): the row
   * says which controls it paints, the sub-focus is resolved against exactly those, and the state
   * follows the answer. `useLayoutEffect` so the commit that swaps the control is already the commit
   * that carries the sub-focus — the screen never paints a focus on a button that does not exist, not
   * even between commits. The wait itself is untouched: while the removal owns the row, its busy
   * trash is the only control painted and it keeps the sub-focus with its ring (T74).
   */
  useLayoutEffect(() => {
    const asked: EpisodeVerb | null =
      inDownload !== null
        ? 'download'
        : inCancel !== null
          ? 'cancel'
          : inDelete !== null
            ? 'delete'
            : null;
    if (asked === null) return;
    const key = inDownload ?? inCancel ?? inDelete;
    if (key === null) return;
    const row = rows.find((candidate) => candidate.key === key);
    const next = followSubfocus(asked, subfocusVerbs(row, removalKey === key));
    if (next === asked) return;
    // One answer, three flags: written together, so the screen can never hold two sub-focuses.
    setInDownload(next === 'download' ? key : null);
    setInCancel(next === 'cancel' ? key : null);
    setInDelete(next === 'delete' ? key : null);
    // The question belongs to the cancellation: a sub-focus that left it takes the question with it.
    if (next !== 'cancel') setConfirmCancel(null);
  }, [inCancel, inDelete, inDownload, removalKey, rows]);

  /**
   * `Baixar` (S2, pedido 6): queue the episode and **stay on the screen**.
   *
   * Same `POST …/watch` the OK key uses, minus the trip: `startWatch` opens the player as soon as the
   * api answers playable, which is exactly what a viewer who pressed the download icon did *not* ask
   * for. The spinner is the item's own, and it ends at the answer — no poll, because nothing here
   * waits for the player to be ready.
   *
   * T53: the answer is a queue row, so the season is re-read before the spinner clears — the row
   * then shows the download that really exists (`Baixando…` plus the `Cancelar` action) instead of
   * looking like nothing happened, which is what made "baixar" look broken from the sofa. A refusal
   * prints the shared per-reason notice; the generic "não foi possível baixar" is gone.
   */
  const downloadOnly = useCallback(
    async (row: TvEpisodeRow): Promise<void> => {
      if (row.episodeId === null) return;
      if (removingRef.current === row.key) return;
      // T68: the row is on its way out — the undo window takes no new write from it.
      if (undoKeyRef.current === row.key) return;
      stopPolling();
      setPending({ key: row.key, phase: 'queuing', message: 'Baixando…' });
      try {
        await watchEpisode(seriesId, row.season, row.number);
        if (!alive.current) return;
        setPending(null);
        reload();
      } catch (reason: unknown) {
        if (!alive.current) return;
        const error = toApiError(reason);
        const notice = watchStartNotice(error.status, error.code, error.message);
        setPending({
          key: row.key,
          phase: 'error',
          message: notice.title,
          detail: notice.description,
        });
      }
    },
    [reload, seriesId, stopPolling],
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
      if (removingRef.current === row.key) return;
      if (undoKeyRef.current === row.key) return;
      stopPolling();
      setPending({ key: row.key, phase: 'queuing', message: 'Cancelando…' });
      try {
        await cancelDownload(row.cancelItemId);
        if (!alive.current) return;
        setPending(null);
        // T81: the question is answered, so it is dropped — but the sub-focus is **not** cleared
        // here. `Cancelar` is still painted until the read lands, and when `Baixar` takes its place
        // the rule (the layout effect above) moves the focus into the new control; clearing it here
        // is exactly what used to leave the returned `Baixar` unreachable from the remote.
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
    if (removingRef.current === row.key) return;
    setInDownload(null);
    setInCancel(row.key);
    setConfirmCancel(row.key);
    setFlash(null);
  }, []);

  /** Drops the armed window: called on the timeout, on any other press, and on leaving the action. */
  const disarmDelete = useCallback((): void => {
    if (armTimer.current !== null) {
      window.clearTimeout(armTimer.current);
      armTimer.current = null;
    }
    setArmedDelete(null);
  }, []);

  /**
   * The first OK on a trash (T64): nothing is written, the button itself turns into the question.
   *
   * The arming lives in the screen and not in the row, because the rule is "one armed control at a
   * time": a second OK anywhere else (or the same OK 3 s later) puts the plain trash back.
   */
  const armDelete = useCallback(
    (row: TvEpisodeRow): void => {
      if (removingDelete !== null || row.episodeId === null || !row.hasFile) return;
      disarmDelete();
      setInDelete(row.key);
      setArmedDelete(row.key);
      setFlash(null);
      setNotice(null);
      armTimer.current = window.setTimeout(() => {
        armTimer.current = null;
        setArmedDelete((current) => (current === row.key ? null : current));
      }, DELETE_ARM_MS);
    },
    [disarmDelete, removingDelete],
  );

  useEffect(() => () => disarmDelete(), [disarmDelete]);

  /**
   * `Excluir` (T44, two stages since T64): the second OK deletes the file.
   *
   * The grammar the user asked for, in order:
   *
   * 1. **The first OK asks on the control** — {@link armDelete}; nothing is sent.
   * 2. **The second OK deletes**, and the still does not move. It wears `data-removing`, the trash
   *    keeps its place with the ring in its own border (T74) and the row stops answering
   *    play/download/cancel.
   * 3. **The card leaves only when the api says the removal is over** — the file, the progress row
   *    and the player session (`confirmEpisodeRemoval`). The screen never decides that by itself,
   *    which is exactly what made a deleted episode still play while the card blinked out and back.
   * 4. **T67: and only when the screen's own read paints the answer.** The proof is about the disk;
   *    the buttons are drawn from the season read, so the ring stays until that read has landed with
   *    the episode coherently actionable again (`awaitEpisodeAction`). Ending it on the `204` left a
   *    window where the card was no longer removing and the play/download it showed answered
   *    nothing — the "travado por um instante" the user reported.
   * 5. **A removal that the api does not confirm is not a removal**: the card stays, the reason is
   *    printed, and nothing was opened for undo.
   *
   * The undo window opens after the write — but only after the proof *and* the read, and its
   * `Desfazer` is a download, because the bytes are not coming back from the disk. T70: the window is
   * **not** the end of the removal on the television. `removalKey` keeps the row in removal (trash
   * still there with its ring, verbs dead) until that window closes, and the window closes in the
   * same commit that re-enables `Baixar` — the card never leaves the flow to wait for anything.
   */
  const deleteRow = useCallback(
    async (row: TvEpisodeRow): Promise<void> => {
      if (row.episodeId === null || !row.hasFile) return;
      if (removingDelete !== null) return;
      if (armedDelete !== row.key) {
        armDelete(row);
        return;
      }

      const episodeId: number = row.episodeId;
      disarmDelete();
      setInDelete(row.key);
      setRemovingDelete(row.key);
      stopPolling();
      setFlash(null);
      setNotice(null);
      // A second removal while the first window is still open: the earlier row must not come back as
      // "downloaded" the moment its mark is replaced, so the season is read again first.
      if (undo.notice !== null) void reload();

      try {
        await deleteEpisodeFile(seriesId, row.season, row.number);
        if (!alive.current) return;

        const proof = await confirmEpisodeRemoval({
          seriesId,
          season: row.season,
          number: row.number,
          episodeId,
        });
        if (!alive.current) return;

        if (!proof.removed) {
          // Not over: the card goes back to what it was, with the reason. No undo, no leaving.
          setRemovingDelete(null);
          setNotice(removalNotice(proof.reason));
          return;
        }

        // The proof is the only thing that invalidates the answer the screen held: without this the
        // stale "playable" the page read before the DELETE kept opening the file it had just lost.
        setPlaybacks((current) => {
          if (current[episodeId] === undefined) return current;
          const next = { ...current };
          delete next[episodeId];
          return next;
        });

        // T67: the removal indicator ends on the read that makes the card usable, not on the write.
        const settlement = await awaitEpisodeAction(refreshDetail, {
          season: row.season,
          number: row.number,
          // The read's own episode, so the answer has to describe the file the api just reported.
          playbackFor: (episode) => playbackFor(playbacksRef.current, episode),
        });
        if (!alive.current) return;

        if (settlement.action === null) {
          // The read that paints the card did not come back, or still reports a file: the card is
          // not usable, so it stops pretending it is — and says why.
          setRemovingDelete(null);
          setNotice(removalNotice(settlement.reason ?? 'unanswered'));
          return;
        }

        // The read landed: the card now paints the episode as re-grabbable. T70: the removal does not
        // end here — the undo window takes it over in this same commit (`removalKey` goes from the
        // write's key to the window's), so the ring never blinks off and the card never leaves.
        setRemovingDelete(null);
        removed.current = row;
        undo.open({
          key: row.key,
          label: `${row.code} · ${row.title}`,
          detail: 'o arquivo não volta do disco; desfazer baixa o episódio de novo',
        });
      } catch (reason: unknown) {
        if (!alive.current) return;
        // The write failed: nothing left, nothing to undo — put the row back and say why.
        setRemovingDelete(null);
        undo.close();
        removed.current = null;
        setPending({
          key: row.key,
          phase: 'error',
          message: `não foi possível excluir: ${toApiError(reason).message}`,
        });
      }
    },
    [
      armDelete,
      armedDelete,
      disarmDelete,
      refreshDetail,
      reload,
      removingDelete,
      seriesId,
      stopPolling,
      undo,
    ],
  );

  /**
   * `Remover da biblioteca` (T44, one press since T54), the series' own destructive verb — with the
   * section's exit animation (T46 §6).
   *
   * `deleteFiles=false` is spelled out: on a television the files staying on the server is the only
   * sensible outcome, and the screen never asks the api to unlink anything behind the viewer's back.
   * That is the one data decision of this verb, and it is named on the hint line under the button —
   * not asked again in a second step. After the `204` the route names a series that no longer exists,
   * so the screen leaves for the shelf instead of re-reading a 404. The DELETE and the fade/collapse
   * run together.
   */
  const removeSeriesNow = useCallback(async (): Promise<void> => {
    if (removingSeries || !Number.isInteger(seriesId) || seriesId <= 0) return;
    setRemovingSeries(true);
    setFlash(null);
    setNotice(null);
    undo.close();
    try {
      await Promise.all([
        removeTvSeries(seriesId, { deleteFiles: false }),
        new Promise<void>((resolve) => window.setTimeout(resolve, REMOVAL_ANIMATION_MS)),
      ]);
      if (!alive.current) return;
      navigate('/tv');
    } catch (reason: unknown) {
      if (!alive.current) return;
      setRemovingSeries(false);
      setNotice(`Não foi possível remover a série: ${toApiError(reason).message}`);
    }
  }, [navigate, removingSeries, seriesId, undo]);

  /**
   * Escape and the webOS back key, with the row's own actions in front of them.
   *
   * A control the ring stepped into is what "back" leaves: the viewer is still on this screen, and
   * leaving the screen would throw the selection away with it. Only with nothing entered does the key
   * mean the old thing — the shelf.
   */
  const handleBack = useCallback((): void => {
    if (inDelete !== null) {
      disarmDelete();
      setInDelete(null);
      return;
    }
    if (inCancel !== null) {
      setInCancel(null);
      setConfirmCancel(null);
      return;
    }
    leaveToLibrary();
  }, [disarmDelete, inCancel, inDelete, leaveToLibrary]);

  /**
   * T70: the season's rows, all of them, always — the undo window no longer filters one out.
   *
   * On the live TV the old "leaving" row was collapsed to height 0 *and* taken out of the ring, which
   * is the hole the viewer complained about. What the window changes is what the card answers, not
   * where it is: the ring can stand on it, and OK there is the undo (see {@link activate}).
   */
  const liveRows = rows;
  /** Where each live row sits in the ring: the stop index is its position among the rows. */
  const stopIndex = useMemo<ReadonlyMap<string, number>>(() => {
    const map = new Map<string, number>();
    liveRows.forEach((row) => map.set(row.key, map.size));
    return map;
  }, [liveRows]);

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
        void removeSeriesNow();
        return;
      }
      if (focus.row === CHIP_ROW) {
        const chip = chips[focus.index];
        if (chip === undefined) return;
        const situation = chip.key.slice('situation:'.length) as SeriesSituation;
        applySituation(situation);
        return;
      }

      const row = liveRows[focus.index];
      if (row === undefined) return;
      // A removal owns the row (T64/T70): while it runs, the card answers exactly one thing, and it
      // is the undo. Before the window opens there is nothing to answer at all.
      if (row.key === removalKey) {
        if (row.key === undoKey) undo.undo();
        return;
      }
      // Belt and braces: the download icon's Enter never reaches the ring (the screen intercepts it
      // before), but if it ever did, the screen must download instead of opening the player.
      if (source === 'key' && inDownload !== null && inDownload === row.key) {
        void downloadOnly(row);
        return;
      }
      if (row.playable) {
        openPlayer(row, playbackForId(playbacks, playbackIds, row.episodeId));
        return;
      }
      if (row.canWatchNow) void startWatch(row);
    },
    [
      applySituation,
      chips,
      downloadOnly,
      inDownload,
      leaveToLibrary,
      liveRows,
      openPlayer,
      playbacks,
      removalKey,
      removeSeriesNow,
      startWatch,
      undo,
      undoKey,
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
    () => (series === null ? [0, 0, 0, 0] : [1, chips.length, 1, liveRows.length]),
    [chips.length, liveRows.length, series],
  );

  const ringMap = useMemo<TvStopMap>(
    () => tvSeriesStopMap(chips.length, liveRows.length),
    [chips.length, liveRows.length],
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
    const index = at !== null && at.row === EPISODE_ROW ? at.index : initialEpisodeIndex(liveRows);
    if (liveRows[index] === undefined) return;
    activateByPointer({ row: EPISODE_ROW, index });
  }, [activateByPointer, liveRows, ring.focused]);

  /* --- inside the row's actions --------------------------------------------- */

  /** Any real move of the ring leaves the sub-controls: the states must never disagree on screen. */
  const ringRow = ring.focused?.row ?? -1;
  const ringKey = ring.focused === null ? null : (liveRows[ring.focused.index]?.key ?? null);
  /** The ring is on the removal stop, which is the row below the first line (T46 §1). */
  const removeStopFocused = ring.focused !== null && ring.focused.row === REMOVE_ROW;
  useEffect(() => {
    setInDownload(null);
    setInCancel(null);
    setConfirmCancel(null);
    setInDelete(null);
    // T64: an OK on any other item disarms the trash too — the question never outlives the press.
    disarmDelete();
  }, [disarmDelete, ringKey, ringRow]);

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
          // T70: once the removal owns this row, the only press it answers is the undo — the same
          // decision the card's own OK takes, so the remote never has to find the toast.
          if (row.key === removalKey) {
            if (row.key === undoKey) undo.undo();
            return;
          }
          // T54: the press is the decision — no second Enter, no question on the row.
          void deleteRow(row);
          return;
        }
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          event.stopPropagation();
          setInDelete(null);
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
      const row = liveRows[focused.index];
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
    deleteRow,
    downloadOnly,
    inCancel,
    inDelete,
    inDownload,
    liveRows,
    removalKey,
    ring.focused,
    rows,
    undo,
    undoKey,
  ]);

  /**
   * The sub-focus a row is **really showing** (T81), for the paint: the state, resolved against the
   * controls the row paints in this very render. The layout effect above writes the same answer back
   * into the state, so the two never disagree for more than one commit — and because the resolution
   * is what the markers are drawn from, the screen cannot paint a focus on an absent control even if
   * it ever did.
   */
  const subfocusOf = (row: TvEpisodeRow, removal: boolean): EpisodeVerb | null => {
    const asked: EpisodeVerb | null =
      inDownload === row.key
        ? 'download'
        : inCancel === row.key
          ? 'cancel'
          : inDelete === row.key
            ? 'delete'
            : null;
    if (asked === null) return null;
    return followSubfocus(asked, subfocusVerbs(row, removal));
  };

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
            ? 'tira a série da biblioteca; os arquivos ficam no disco'
            : (focusedChip?.description ?? 'escolha uma situação para o tracker')}
        </p>

        {/*
          The series' own destructive verb (T44, one press since T54), the last stop of the left
          column. It sits outside the `Situação da série` group on purpose: it is not a situation, and
          a screen reader must not announce it as one. The data decision — `deleteFiles: false` — is
          stated on the hint line above it, which is where the viewer reads what the press will cost;
          what the button does not do any more is ask.
        */}
        {series === null ? null : (
          <div className="tv-series-removal" data-tv-removal-surface>
            <button
              type="button"
              className="tv-series-chip tv-series-remove"
              data-tv-card
              data-tv-remove-series
              data-focused={removeStopFocused ? 'true' : 'false'}
              data-removing={removingSeries ? 'true' : 'false'}
              tabIndex={-1}
              ref={ring.registerCard(REMOVE_ROW, 0)}
              onPointerDown={() => focusByPointer({ row: REMOVE_ROW, index: 0 })}
              onClick={() => {
                focusByPointer({ row: REMOVE_ROW, index: 0 });
                void removeSeriesNow();
              }}
              aria-label="Remover da biblioteca"
            >
              {removingSeries ? 'Removendo…' : 'Remover da biblioteca'}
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
          {rows.map((row) => {
            const here = pending !== null && pending.key === row.key ? pending : null;
            const state = here === null ? null : here.message;
            // T53: the reason under a failed action, printed as its own line instead of being
            // folded into the title (the blocklist reason is the whole point of that 409).
            const reason = here !== null && here.phase === 'error' ? (here.detail ?? null) : null;
            const awaitingConfirm = confirmCancel === row.key;
            /*
             * T70: every row of the season is a stop, always. The undo window used to take the row
             * out of the ring and collapse it (T54/T68); the viewer asked for the opposite — the card
             * the removal owns stays where it is, undecorated, until it is downloadable again.
             */
            const stop = stopIndex.get(row.key) ?? null;
            /**
             * T70: the removal owns this card — the write, the proof, the read that paints the
             * answer, and the undo window that follows. One state, worn for its whole length: the
             * card keeps its place, its height and its paint, the trash keeps the ring, and the row
             * answers nothing but the undo.
             */
            const removal = removalKey === row.key;
            /**
             * T81: the sub-focus the card is really showing — the state resolved against the
             * controls this row paints in this render. One value for the three markers below, so a
             * row can never claim a sub-focus in a corner that is empty.
             */
            const subfocus = subfocusOf(row, removal);
            const downloadFocused = subfocus === 'download';
            const cancelFocused = subfocus === 'cancel';
            const deleteFocused = subfocus === 'delete';
            /** T70: the undo window is open on this card — the band that offers `Desfazer`. */
            const undoing = undoKey === row.key;
            /** The first OK asked on this row's trash; the second one deletes. */
            const armed = armedDelete === row.key;
            const cardLabel = [
              row.code,
              row.title,
              removal ? (undoing ? 'removido, desfazer' : 'removendo o arquivo') : row.orb.label,
              row.note === null || removal ? null : row.note,
            ]
              .filter((part): part is string => part !== null)
              .join(', ');
            /*
             * T70: the wrapper owns the removal state, because it is the element the stylesheet
             * draws. `data-removing` is the whole removal (write, settle and undo window alike) and
             * `data-undo` marks the window inside it — an addition, never a second state: the row is
             * never collapsed, faded out or hidden while either is true.
             */
            return (
              <li
                key={row.key}
                className="tv-series-item-wrap"
                data-removing={removal ? 'true' : 'false'}
                data-undo={undoing ? 'true' : 'false'}
                aria-busy={removal ? 'true' : 'false'}
              >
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
                  data-focused={
                    stop !== null && ring.isFocused(EPISODE_ROW, stop) ? 'true' : 'false'
                  }
                  data-subfocus={subfocus === null ? 'false' : 'true'}
                  data-playable={row.playable ? 'true' : 'false'}
                  data-pending={here?.phase ?? 'none'}
                  aria-busy={removal || (here !== null && here.phase !== 'error')}
                  tabIndex={-1}
                  ref={stop === null ? undefined : ring.registerCard(EPISODE_ROW, stop)}
                  onPointerDown={
                    stop === null
                      ? undefined
                      : () => focusByPointer({ row: EPISODE_ROW, index: stop })
                  }
                  onClick={
                    stop === null
                      ? undefined
                      : () => activateByPointer({ row: EPISODE_ROW, index: stop })
                  }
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
                      {undoing ? (
                        /*
                         * T70: the second chance sits on the card and never hides it. It is a real
                         * button, so the pointer can take the undo where the viewer is looking; the
                         * ring's OK on the card does the same thing (`activate`). The toast still
                         * exists — two ways to the same decision, neither of them a hole in the list.
                         */
                        <button
                          type="button"
                          className="tv-series-undo-band"
                          data-tv-undo-hint
                          tabIndex={-1}
                          aria-label={`Desfazer a remoção de ${row.code}: baixa o episódio de novo`}
                          title="Desfazer baixa o episódio de novo"
                          onClick={(event) => {
                            event.stopPropagation();
                            undo.undo();
                          }}
                        >
                          removido
                          <span className="tv-series-undo-band-action">desfazer</span>
                        </button>
                      ) : removal ? null : state !== null ? (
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
                    {reason === null ? null : (
                      <span className="tv-series-item-detail" data-tv-detail>
                        {reason}
                      </span>
                    )}
                  </span>

                  <EpisodeOrbView
                    orb={row.orb}
                    downloadPercent={downloadPercents.get(row.key) ?? null}
                  />

                  {row.controls.includes('download') && !removal ? (
                    <button
                      type="button"
                      className="tv-series-download"
                      data-download-id={row.key}
                      data-download-focused={downloadFocused ? 'true' : 'false'}
                      disabled={removal}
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

                  {!row.controls.includes('cancel') || removal ? null : (
                    <button
                      type="button"
                      className="tv-series-cancel"
                      data-cancel-id={row.key}
                      data-cancel-confirm={awaitingConfirm ? 'true' : 'false'}
                      data-cancel-focused={cancelFocused ? 'true' : 'false'}
                      disabled={removal}
                      tabIndex={-1}
                      onClick={(event) => {
                        event.stopPropagation();
                        // The pointer gets the same two steps as the remote: ask, then do it.
                        if (awaitingConfirm) void cancelRow(row);
                        else askCancel(row);
                      }}
                      aria-label={`Cancelar o download de ${row.code}`}
                      title={`Cancelar o download de ${row.code}`}
                    >
                      {/* T64: an icon in the same box as the trash — no word on the row. */}
                      <StopGlyph />
                    </button>
                  )}

                  {/*
                    T44/T64: the episode's file, deleted in two stages on this button. The first OK
                    arms it (danger ring, the glyph becomes a check); the second one deletes.

                    T74: the button is the surface of the wait, never the card. It stays exactly
                    where it is for the whole removal — the write, the proof, the read and the undo
                    window — non-interactive, with the ring spinning in its own border, and it gives
                    way to `Baixar` only when the episode is downloadable again. That is why it is
                    rendered on `removal` too: the file is already gone from the read halfway through,
                    and the loading must not go with it.

                    No label, no question in words: the accessible name says exactly what it deletes
                    and from which series, and it says which of the two presses it is waiting for.
                  */}
                  {row.hasFile || removal ? (
                    <button
                      type="button"
                      className="tv-series-delete"
                      data-delete-id={row.key}
                      data-delete-focused={deleteFocused ? 'true' : 'false'}
                      data-delete-armed={armed ? 'true' : 'false'}
                      data-delete-busy={removal ? 'true' : 'false'}
                      disabled={removal}
                      aria-busy={removal ? 'true' : 'false'}
                      tabIndex={-1}
                      onClick={(event) => {
                        event.stopPropagation();
                        // One press arms, the next one deletes — the same call decides which.
                        void deleteRow(row);
                      }}
                      onFocus={() => {
                        if (ring.focused?.row === EPISODE_ROW && ringKey === row.key) {
                          setInDelete(row.key);
                        }
                      }}
                      aria-label={
                        removal
                          ? `Excluindo o arquivo de ${row.code}…`
                          : armed
                            ? `Confirmar a exclusão do arquivo de ${row.code} · ${row.title} · ${title}`
                            : `Excluir o arquivo de ${row.code} · ${row.title} · ${title}`
                      }
                      title={
                        armed
                          ? 'OK de novo confirma a exclusão'
                          : `Excluir o arquivo de ${row.code} de ${title}`
                      }
                    >
                      {removal ? (
                        <>
                          <span className="tv-series-delete-glyph-icon">
                            <DeleteGlyph />
                          </span>
                          <span className="tv-series-delete-ring" aria-hidden="true" />
                        </>
                      ) : armed ? (
                        <ConfirmGlyph />
                      ) : (
                        <DeleteGlyph />
                      )}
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

      {/* The second chance (T54): it appears after the write, and it is the only undo on the screen. */}
      <UndoToast
        className="undo-toast--tv"
        notice={undo.notice}
        phase={undo.phase}
        error={undo.error}
        onUndo={undo.undo}
      />
    </section>
  );
}
