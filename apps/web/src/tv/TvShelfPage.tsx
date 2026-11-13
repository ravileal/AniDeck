import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { useNavigate } from 'react-router-dom';
import { toApiError } from '../api/client';
import { getPlayback, playbackErrorMessage, playerSrc } from '../api/playback';
import { fetchSeries, titleMetaCardLabel } from '../api/series';
import type { PlaybackDTO, QueueItemDTO, QueueState, SeriesDTO } from '../api/types';
import { useQueueStream } from '../pages/useQueueStream';
import { useApi } from '../state/useApi';
import { useTvFocus } from './useTvFocus';
import type { TvFocus } from './useTvFocus';
import { tvNavigation } from './tvNavigation';
import { TV_SHELF_FOCUS, tvFocusMemory } from './tvFocusMemory';

/**
 * `/tv` — the 10-foot shelf (task T37, F1 and F2).
 *
 * One screen, two horizontal shelves: "Na fila" (what the tracker is downloading or imported) and
 * "Biblioteca" (the tracklist). It is a *route of its own* instead of a TV-flavoured LibraryPage for
 * the reason the plan gives: the desktop screens stay byte-for-byte what they were, so a TV change
 * can never regress a mouse user.
 *
 * Data comes from the calls the desktop screens already make — `GET /api/v1/series` (LibraryPage)
 * and the queue stream `/api/v1/queue/stream` (QueuePage) — so the shelf is live for free and there
 * is no endpoint that exists only for the television. Playback is the one extra read, one per queue
 * row, exactly like `PlaybackButton` does it: the api decides whether an episode can play.
 *
 * Cards carry a *clean* title on purpose (the series' display name, never the release name) plus a
 * state badge, the episode span and the download percentage when there is one. OK opens the player
 * on a whole page (`location.href`) — no modal, no iframe; a card that cannot play says why instead
 * of navigating into a broken player.
 */

/** The PT-BR words behind `QueueItemDTO.state`, as the TV badge prints them (F1: UI in PT-BR). */
export const QUEUE_STATE_LABEL: Readonly<Record<QueueState, string>> = {
  queued: 'na fila',
  published: 'publicado',
  downloading: 'baixando',
  importing: 'importando',
  imported: 'importado',
  failed: 'falhou',
  cancelled: 'cancelado',
  swapped: 'trocado',
};

/**
 * The states that still mean "the tracker is doing something about this row".
 *
 * The api answers with its whole history — after a season of testing, the sandbox's queue holds 39
 * rows, 21 of them `imported`, 8 `swapped`, 7 `cancelled`. On a 10-foot screen that is not a queue,
 * it is a pile: the shelf named "Na fila" started with 39 cards of finished work and pushed the
 * library — the thing a viewer actually wants — off the first screen. An imported row is not in the
 * queue anymore; what it became is a file in the library, which is the shelf right below. A swapped
 * or cancelled row is a closed chapter of the swap chain (the tracker already moved on). What is
 * left is the honest reading of "fila": waiting, handed to the hub, downloading, importing, or dead
 * in a way someone has to look at.
 */
export const ACTIVE_QUEUE_STATES: ReadonlySet<QueueState> = new Set<QueueState>([
  'queued',
  'published',
  'downloading',
  'importing',
  'failed',
]);

/** The queue rows the TV shows, in the api's order. */
export function activeQueueItems(items: readonly QueueItemDTO[]): QueueItemDTO[] {
  return items.filter((item) => ACTIVE_QUEUE_STATES.has(item.state));
}

/** What the shelf needs to know about one row's playback, resolved once per queue list. */
export interface TvPlayback {
  /** Absolute player URL; `null` when the api says this row cannot play right now. */
  url: string | null;
  /** The sentence the card shows instead of a dead OK, when `url` is `null`. */
  reason: string | null;
}

/** One card of the shelf: everything the markup paints, no fetch inside. */
export interface TvCard {
  id: string;
  /** Display title: the series' name, never a release name. */
  title: string;
  /** Episode span (`S01E03`) or the library's `formato · ano · eps`. */
  meta: string;
  /** Estado, em PT-BR. */
  badge: string;
  /** 0–100 while a torrent is downloading; `null` everywhere else. */
  progress: number | null;
  /** Why this card cannot open the player; `null` when it can. */
  reason: string | null;
  /** In-app route the card opens (the library shelf); `null` for a player card. */
  href: string | null;
  /** Absolute player URL (the queue shelf); `null` when there is nothing to play. */
  playerUrl: string | null;
  cover: string | null;
}

export interface TvShelf {
  id: string;
  title: string;
  cards: TvCard[];
}

const pad2 = (value: number): string => String(value).padStart(2, '0');

/**
 * `S01E03`, `S01E01–E12` for a pack, `S01E05+3` for a scattered list. The card is 320px wide, so the
 * span has to read in one glance: a contiguous pack is a range, anything else counts what is there.
 */
export function episodeLabel(season: number, episodes: readonly number[]): string {
  const numbers = [...episodes].sort((left, right) => left - right);
  const first = numbers[0];
  if (first === undefined) return `S${pad2(season)}`;
  if (numbers.length === 1) return `S${pad2(season)}E${pad2(first)}`;

  const last = numbers[numbers.length - 1] ?? first;
  const contiguous = last - first + 1 === numbers.length;
  return contiguous
    ? `S${pad2(season)}E${pad2(first)}–E${pad2(last)}`
    : `S${pad2(season)}E${pad2(first)}+${numbers.length - 1}`;
}

/** The player answer as a card can use it; `playerSrc` owns the token/hash/local assembly (T36). */
export function playbackFromAnswer(answer: PlaybackDTO): TvPlayback {
  const url = answer.enabled === true ? playerSrc(answer) : null;
  if (url !== null) return { url, reason: null };
  const reason =
    answer.reason !== undefined && answer.reason !== null && answer.reason.trim() !== ''
      ? answer.reason
      : answer.enabled !== true
        ? 'player não configurado neste stack'
        : 'sem arquivo para assistir';
  return { url: null, reason };
}

/**
 * One queue row as a card. `progress` is the hub's percentage, and it is only painted while the row
 * is downloading: an imported row showing `100%` would read as "still running".
 */
export function queueCard(
  item: QueueItemDTO,
  playback: TvPlayback | null,
  percent: number | null,
): TvCard {
  const progress =
    item.state === 'downloading' && percent !== null && Number.isFinite(percent)
      ? Math.max(0, Math.min(100, Math.round(percent)))
      : null;

  return {
    id: `queue:${item.id}`,
    title: item.series.title,
    meta: episodeLabel(item.season, item.episodes),
    badge: QUEUE_STATE_LABEL[item.state],
    progress,
    reason: playback?.reason ?? null,
    href: null,
    playerUrl: playback?.url ?? null,
    cover: null,
  };
}

/**
 * One series as a card. No playback read here: an episode id is what the player route takes, and
 * only the series screen knows which episode. OK therefore opens the series *of the TV*
 * (`/tv/series/:id`) — a page of the same app, still a whole page — instead of promising a player
 * the shelf cannot address, and the desktop's `/series/:id` stays what it was for a mouse.
 */
export function seriesCard(series: SeriesDTO): TvCard {
  const badge =
    series.airingStatus === 'RELEASING'
      ? 'em exibição'
      : series.monitored
        ? 'na biblioteca'
        : 'sem acompanhamento';

  return {
    id: `series:${series.id}`,
    title: series.titleRomaji,
    meta: titleMetaCardLabel({
      format: series.format,
      year: series.year,
      episodesTotal: series.episodesTotal,
    }),
    badge,
    progress: null,
    reason: null,
    href: `/tv/series/${series.id}`,
    playerUrl: null,
    cover: series.coverImage,
  };
}

/**
 * The first card a press of OK would actually do something on.
 *
 * A remote lands on a card and the viewer presses OK; if that card is a queue row the api cannot
 * play (it says why: `torrent_not_in_player`, `file_unknown`), the press is swallowed and the first
 * thing the screen taught was that OK does nothing. So the ring opens on the first card that has a
 * player or a route, and the cards that cannot be opened stay one arrow away, with their reason
 * still printed. `null` when nothing can be opened at all — the caller then starts at the top-left
 * card, which is where a dead screen has to show its reasons.
 *
 * Deliberately computed from the *current* render: a queue row whose playback read has not answered
 * yet cannot be opened yet, so it does not steal the first stop from a library card that can.
 */
export function firstActionableStop(shelves: readonly TvShelf[]): TvFocus | null {
  for (let row = 0; row < shelves.length; row += 1) {
    const cards = shelves[row]?.cards ?? [];
    for (let index = 0; index < cards.length; index += 1) {
      const card = cards[index];
      if (card !== undefined && (card.playerUrl !== null || card.href !== null)) {
        return { row, index };
      }
    }
  }
  return null;
}

export function TvShelfPage(): ReactElement {
  const navigate = useNavigate();
  const library = useApi((signal) => fetchSeries({ signal }));
  const queue = useQueueStream();

  const series = library.data ?? [];
  // Only the rows the tracker is still working on: the rest of the api's history is not a queue.
  const items = useMemo(() => activeQueueItems(queue.items ?? []), [queue.items]);

  /**
   * Playback per queue row. Keyed on the *ids*, not on the array: the stream hands a new list on
   * every frame, and re-reading the api for every progress tick would be a request storm.
   */
  const queueKey = items.map((item) => item.id).join(',');
  const [playbacks, setPlaybacks] = useState<Readonly<Record<string, TvPlayback>>>({});

  useEffect(() => {
    if (queueKey === '') return;

    let active = true;
    const controller = new AbortController();

    void Promise.all(
      queueKey.split(',').map(async (id): Promise<readonly [string, TvPlayback]> => {
        try {
          const answer = await getPlayback('queue', id, { signal: controller.signal });
          return [id, playbackFromAnswer(answer)] as const;
        } catch (reason: unknown) {
          if (controller.signal.aborted) return [id, { url: null, reason: null }] as const;
          return [id, { url: null, reason: playbackErrorMessage(toApiError(reason)) }] as const;
        }
      }),
    ).then((entries) => {
      if (!active) return;
      const next: Record<string, TvPlayback> = {};
      for (const [id, playback] of entries) next[id] = playback;
      setPlaybacks(next);
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [queueKey]);

  const shelves = useMemo<TvShelf[]>(() => {
    const next: TvShelf[] = [];

    if (items.length > 0) {
      next.push({
        id: 'queue',
        title: 'Na fila',
        cards: items.map((item) => {
          const infoHash = item.source?.infoHash ?? null;
          const torrent =
            infoHash === null ? undefined : queue.torrents.get(infoHash.toLowerCase());
          return queueCard(item, playbacks[item.id] ?? null, torrent?.percent ?? null);
        }),
      });
    }

    if (series.length > 0) {
      next.push({ id: 'library', title: 'Biblioteca', cards: series.map(seriesCard) });
    }

    return next;
  }, [items, playbacks, queue.torrents, series]);

  /** What the ring walks: one number per shelf, in render order. */
  const rows = useMemo(() => shelves.map((shelf) => shelf.cards.length), [shelves]);

  /**
   * The card the viewer left, read once at mount. Coming back from a series (or from the player
   * behind it) is a fresh document, so the ring's stop is restored from `tvFocusMemory` instead of
   * starting at the top-left card again — with a remote, finding the same card costs N presses.
   */
  const remembered = useRef<string | null>(tvFocusMemory.recall(TV_SHELF_FOCUS));
  const initial = useMemo<TvFocus | null>(() => {
    const id = remembered.current;
    if (id !== null) {
      for (let row = 0; row < shelves.length; row += 1) {
        const index = shelves[row]?.cards.findIndex((card) => card.id === id) ?? -1;
        if (index >= 0) return { row, index };
      }
    }
    return firstActionableStop(shelves);
  }, [shelves]);

  /**
   * OK. A player URL wins (that is the TV's whole point); otherwise an in-app route; otherwise the
   * card has already said why nothing will happen and the press is simply swallowed.
   */
  const activate = useCallback(
    (focus: TvFocus): void => {
      const card = shelves[focus.row]?.cards[focus.index];
      if (card === undefined) return;
      if (card.playerUrl !== null) {
        tvNavigation.open(card.playerUrl);
        return;
      }
      if (card.href !== null) {
        // Remembered before leaving: the series screen hands the same card back on 461.
        tvFocusMemory.remember(TV_SHELF_FOCUS, card.id);
        navigate(card.href);
      }
    },
    [navigate, shelves],
  );

  const ring = useTvFocus({
    rows,
    initial,
    onActivate: activate,
    onBack: () => tvNavigation.back(),
  });

  const loading = library.loading && series.length === 0 && queue.items === null;
  const empty = !loading && shelves.length === 0;

  return (
    <section className="tv-page" aria-label="Estante da TV">
      <header className="tv-page-header">
        <h1 className="tv-page-title">Sua estante</h1>
        <p className="tv-page-hint">Setas para navegar · OK para abrir · Voltar para sair</p>
      </header>

      {library.error !== null ? (
        <p className="tv-page-status" role="alert">
          Não foi possível carregar a biblioteca: {library.error.message}
        </p>
      ) : null}

      {loading ? (
        <p className="tv-page-status" role="status">
          Carregando…
        </p>
      ) : null}

      {empty ? (
        <p className="tv-page-status" role="status">
          Nada por aqui ainda. Adicione um anime pela biblioteca do desktop.
        </p>
      ) : null}

      {shelves.map((shelf, rowIndex) => (
        <section className="tv-shelf" aria-label={shelf.title} key={shelf.id}>
          <h2 className="tv-shelf-heading">{shelf.title}</h2>
          <div className="tv-shelf-track" data-tv-shelf>
            {shelf.cards.map((card, index) => (
              <button
                type="button"
                key={card.id}
                className="tv-card"
                data-tv-card
                data-card-id={card.id}
                data-focused={ring.isFocused(rowIndex, index) ? 'true' : 'false'}
                tabIndex={-1}
                ref={ring.registerCard(rowIndex, index)}
                onClick={() => activate({ row: rowIndex, index })}
                aria-label={`${card.title}, ${card.meta}, ${card.badge}${
                  card.reason === null ? '' : `. ${card.reason}`
                }`}
              >
                {card.cover === null ? null : (
                  <img className="tv-card-cover" src={card.cover} alt="" loading="lazy" />
                )}
                <span className="tv-card-body">
                  <span className="tv-card-title">{card.title}</span>
                  <span className="tv-card-meta">{card.meta}</span>
                  <span className="tv-card-badge">
                    {card.badge}
                    {card.progress === null ? '' : ` · ${card.progress}%`}
                  </span>
                  {card.reason === null ? null : (
                    <span className="tv-card-reason">{card.reason}</span>
                  )}
                </span>
                {card.progress === null ? null : (
                  <span
                    className="tv-card-progress"
                    role="progressbar"
                    aria-valuenow={card.progress}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label="Progresso do download"
                    style={{ width: `${card.progress}%` }}
                  />
                )}
              </button>
            ))}
          </div>
        </section>
      ))}
    </section>
  );
}
