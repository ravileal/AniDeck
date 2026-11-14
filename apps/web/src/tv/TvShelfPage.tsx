import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { api, toApiError } from '../api/client';
import {
  addAnime,
  fetchSeries,
  searchAnime,
  titleMetaCardLabel,
  titleInitials,
} from '../api/series';
import type { AnimeMetadataDTO, EpisodeDTO, SeriesDTO } from '../api/types';
import { useApi } from '../state/useApi';
import type { TvEpisode, TvEpisodeProgress, TvSeriesSummary } from './tvSeriesApi';
import { TV_SHELF_FOCUS, tvFocusMemory } from './tvFocusMemory';
import { columnOf, lineOf, tvActionFor } from './useTvFocus';

/**
 * `/tv` — the 10-foot home (task T37; F5/S3 built the screen, F6/S1 turned all of it into a wall).
 *
 * The screen is one column of three **poster grids**: `Lançando recentemente`, `Continuar
 * assistindo` and `Biblioteca`, in that order, all sharing the same six/four/three tracks and the
 * same 24px gutter. F5 left the first two as 140px rows because each of their cards is about *one
 * episode* and wanted the code and the badge on a line of their own; the viewer's answer was that
 * three readings of the same shelf must not have three shapes — so the episode code and the badge
 * moved **onto the tile** (a two-line title, one line `S01E07`, one line of badge over the cover),
 * and the geometry of the page became one rule instead of three.
 *
 * What this screen is *not*: another data source. It reads the calls the desktop already makes —
 * `GET /api/v1/series` for the library and `GET /api/v1/series/:id/episodes` for the two per-episode
 * facts F5 added (`progress`, `thumbUrl`) — plus `GET /api/v1/metadata/search` and
 * `POST /api/v1/series` for the search, which is the desktop's own pair. Nothing here exists only
 * for the television.
 *
 * ## The artwork
 *
 * Every tile paints `series.coverImage` — AniList's **poster**, ~2:3, the ratio of the box — and
 * never `bannerImage`. A banner is 16:9 art composed for a background; cropping it into 2:3 keeps
 * the middle of the picture, which for a character shot is a nose or a strand of hair (Sakurasou on
 * the sandbox showed exactly that). The banner still has one job on the television, and it is the
 * series screen's, not this one's.
 *
 * The api's `SeriesDTO` exposes a single `coverImage` string, filled from the *medium* variant
 * AniList serves. There is no `extraLarge` (nor a size-selecting variant) in the DTO, so a 284px
 * tile upscales a 230px cover slightly. That is a **DTO gap reported, not worked around**: rewriting
 * `/medium/` into another path would be inventing a URL, and the api's contract is the api's.
 *
 * ## The ring, and the cut at the top
 *
 * Focus (a remote has five keys and no pointer):
 * - the ring is `focusedId` — a **card id**, never an index. The sections are live (episode reads
 *   land after the library), so an index would move under the viewer every time a request answered;
 * - ←/→ walk a line of the grid and stop at its edges; ↑/↓ change line on the *measured* column
 *   count (`grid-template-columns` of the painted grid, the same arithmetic `useTvFocus` runs);
 * - at the top line ↑ leaves for the section above — and from the very first card of the page it
 *   climbs to the search field; ↓ on the last line enters the section below (or the end of the page);
 * - OK opens the series (`/tv/series/:id`), or hands the field the focus when the ring is on it;
 * - Escape/461 (webOS back) closes the results overlay and hands the ring back to the card it came
 *   from; with no results it climbs to the field, and from there it does nothing — it is the top.
 *
 * Scrolling is *this page's* job, because neither the browser nor `scrollIntoView` knows about the
 * sticky search bar: an element whose `rect.top` is 0 is "visible" to them and completely hidden
 * behind the bar, which is the cut the viewer reported on the way back to the first card. So the
 * page keeps its own scrollport (`.tv-home`, `overflow-y: auto`, `scroll-padding-top` for any native
 * scroll) and, after every ring move, measures the focused card with `getBoundingClientRect()` and
 * scrolls by the exact delta that puts it inside the band the bar leaves free (see
 * `scrollDeltaFor`). `offsetTop` is never used: it is measured from the `offsetParent`, which is
 * `.tv-tile` inside `.tv-home-grid` — the number would be the card's place inside its own row.
 *
 * ## The search overlay
 *
 * Typing opens a panel **over** the page, not instead of it: the three sections stay mounted and
 * dimmed under a scrim, so closing the search puts the viewer back exactly where they were. OK on a
 * result opens the series — adding it to the library first when it is not tracked yet, because a
 * series page needs a local id and `POST /api/v1/series` is what mints one. Adding *without*
 * leaving is the secondary verb: the chip on the tile does it with the pointer.
 *
 * The focus engine lives here instead of in `useTvFocus` on purpose: that hook owns a single grid
 * and this page has three of them plus an overlay sharing one ring, and a press has to mean "walk
 * this grid" or "leave for the neighbour" depending on which one the viewer is in. The hook's pure
 * geometry (`columnOf`, `lineOf`) and its key vocabulary (`tvActionFor`) are reused so both screens
 * read the remote the same way.
 */

/** Where the ring sits when it is not on a card: the search field above the shelves. */
export const SEARCH_STOP = 'search';

/** The window «Lançando recentemente» looks back for an episode that just aired. */
export const RECENT_PAST_DAYS = 7;

/**
 * And how far ahead it looks for the next one. Two weeks, not one: the sandbox's airing show has
 * its next episode 7 days and 4 hours away, and a show whose episode lands *next Friday* is still
 * news to a viewer standing in front of the TV tonight.
 */
export const RECENT_FUTURE_DAYS = 14;

/** `350 ms` of silence before the field asks AniList — the number the F5 spec pins. */
export const SEARCH_DEBOUNCE_MS = 350;

/** One character is not a query; two is the desktop's own floor for a useful answer. */
export const SEARCH_MIN_CHARS = 2;

/** How many series are read at once when the home collects episodes. */
export const EPISODE_FANOUT = 4;

/**
 * The breathing room left between a card and the edge it is scrolled against: the ring is a 4px
 * border drawn *outside* the card's box in spirit, and a card landing exactly on the scrollport
 * edge reads as cut even when the geometry says it is not.
 */
export const CARD_MARGIN = 8;

const DAY_MS = 86_400_000;

const pad2 = (value: number): string => String(value).padStart(2, '0');

const optionalString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

/**
 * The series list's row: the desktop's `SeriesDTO` plus the banner F5 added. Optional in the wire
 * shape so an api deployed before the column existed reads as `null` instead of `undefined`.
 */
export const asTvSeries = (raw: SeriesDTO): TvSeriesSummary => ({
  ...raw,
  bannerImage: optionalString((raw as SeriesDTO & { bannerImage?: unknown }).bannerImage),
});

/** The episodes read, with the two F5 facts normalised (the api's list is typed without them). */
export const asTvEpisode = (raw: EpisodeDTO): TvEpisode => {
  const episode = raw as EpisodeDTO & { progress?: unknown; thumbUrl?: unknown };
  return {
    ...raw,
    progress: readProgress(episode.progress),
    thumbUrl: optionalString(episode.thumbUrl),
  };
};

function readProgress(value: unknown): TvEpisodeProgress | null {
  if (typeof value !== 'object' || value === null) return null;
  const row = value as Record<string, unknown>;
  const position = row['positionSeconds'];
  const duration = row['durationSeconds'];
  if (typeof position !== 'number' || typeof duration !== 'number') return null;
  return { positionSeconds: position, durationSeconds: duration, watched: row['watched'] === true };
}

/** One card of the home: everything the tile paints, nothing it has to fetch. */
export interface TvHomeCard {
  /**
   * The ring's stop. Unique **per section** (`continue:series:4`, `library:series:4`): the same
   * series legitimately appears in more than one section, and a duplicate id would send the ring to
   * the wrong card every time the viewer walked between them.
   */
  id: string;
  /**
   * What `tvFocusMemory` writes when this card is opened (`series:4`). It is the series, not the
   * section: coming back from the series screen lands on the *first* live card of that series, which
   * is the section that matters (a show that aired yesterday is «Lançando recentemente» first).
   */
  memoryId: string;
  /**
   * `series` opens `/tv/series/:id`; `result` is a search answer and its OK opens the series too —
   * adding it to the library first, because the page needs a local id.
   */
  kind: 'series' | 'result';
  title: string;
  /** The episode this card is about (`S01E07`), or `null` for a plain library card. */
  episode: string | null;
  /** The series' own summary (`TV · 2018 · 13 eps`) or, for a result, the same three facts. */
  meta: string;
  /** `em exibição`, `há 5 dias`, `faltam 12 min`, `Adicionar`… */
  badge: string | null;
  /** 0–100 while the card is a half-watched episode; `null` everywhere else. */
  progress: number | null;
  /**
   * `coverImage` only — the 2:3 poster. A banner is wide art and cropping it into the tile's ratio
   * shows a slice of the middle, which is how a card ended up painting «only the hair» of its show.
   */
  cover: string | null;
  /** Where OK goes for a series card. Filled in for a result once it has a local id. */
  href: string | null;
  /** AniList id of a search result; `null` on a library card. */
  anilistId: number | null;
  /** The series id, so a section can be read without parsing the card id. */
  seriesId: number | null;
}

/** One stacked group of the home, in the order the page renders. */
export interface TvHomeSection {
  /**
   * `results` is the search overlay — mounted over the shelves, never between them. The other three
   * are the page.
   */
  id: 'results' | 'recent' | 'continue' | 'library';
  title: string;
  cards: TvHomeCard[];
}

/** The section id the overlay owns: the one place the page paints outside its column. */
export const RESULTS_SECTION = 'results';

/** A line always holds at least one card; the same floor `useTvFocus` applies to its own count. */
const normaliseColumns = (columns: number): number =>
  Number.isFinite(columns) && columns >= 1 ? Math.floor(columns) : 1;

/**
 * How many tiles share a line of the grid, read from the paint instead of from a constant.
 *
 * `grid-template-columns` is the resolved track list the browser actually laid out
 * (`284px 284px 284px …`), so the answer follows the stylesheet's breakpoints — six tracks at
 * 1920, four at 1280, three at 900 — with no second copy of those numbers in the TypeScript. A
 * cleared value (`none`, or a document with no layout at all) falls back to a single line, which is
 * the degenerate reading: every ←/→ leaves the section.
 */
export function gridColumnsOf(grid: Element | null): number {
  if (grid === null) return 1;
  const tracks = getComputedStyle(grid).gridTemplateColumns;
  if (typeof tracks !== 'string') return 1;
  const value = tracks.trim();
  if (value === '' || value === 'none') return 1;
  return normaliseColumns(value.split(/\s+/).length);
}

// ---------------------------------------------------------------------------
// the scroll pass
// ---------------------------------------------------------------------------

/** The vertical window a card has to fit into, in viewport pixels (`top < bottom`). */
export interface ScrollBand {
  top: number;
  bottom: number;
}

/**
 * How far the scrollport must move so that `rect` sits *inside* `band` — the pure half of the pass
 * the focus effect runs after every ring move.
 *
 * The reading is in viewport coordinates (`getBoundingClientRect()`), which is the only frame that
 * means the same thing for the first card of the page and the eighth of a grid: scrolling by `d`
 * moves every rect by `-d`, so the answer is a subtraction, not a composition of `offsetTop`s.
 *
 * Three cases, and the order matters:
 * 1. **taller than the band** — the top is the end worth keeping; the card's title is what the
 *    viewer is looking for and its feet can run off the bottom;
 * 2. **above the band** (the reported bug: `rect.top` was >= 0 but negative *inside* the sticky
 *    bar) — scroll up by exactly the overshoot;
 * 3. **below the band** — scroll down by exactly the overshoot.
 * Anything already inside answers `0`, so a card that did not move is not scrolled to.
 */
export function scrollDeltaFor(rect: { top: number; bottom: number }, band: ScrollBand): number {
  const height = rect.bottom - rect.top;
  const available = band.bottom - band.top;
  if (!Number.isFinite(height) || !Number.isFinite(available) || available <= 0) return 0;
  if (height > available) return rect.top - band.top;
  if (rect.top < band.top) return rect.top - band.top;
  if (rect.bottom > band.bottom) return rect.bottom - band.bottom;
  return 0;
}

const px = (value: string): number => {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * The band a scrollport actually offers, in viewport pixels: its own visible height, minus the
 * padding it paints, minus the sticky search bar it carries — a card that stops *under* the bar is
 * the cut this whole section exists to kill.
 */
function bandOf(scroller: HTMLElement, sticky: HTMLElement | null): ScrollBand {
  const rect = scroller.getBoundingClientRect();
  const view = typeof window === 'undefined' ? 0 : window.innerHeight;
  const top = Math.max(rect.top, 0);
  const bottom = view > 0 ? Math.min(rect.bottom, view) : rect.bottom;
  const style = getComputedStyle(scroller);
  let insetTop = top + px(style.paddingTop);
  const insetBottom = bottom - px(style.paddingBottom);

  const bar = sticky === null ? null : sticky.getBoundingClientRect();
  if (bar !== null && bar.height > 0 && bar.bottom > top && bar.bottom <= insetBottom) {
    insetTop = Math.max(insetTop, bar.bottom);
  }

  const low = insetTop + CARD_MARGIN;
  return { top: low, bottom: Math.max(insetBottom - CARD_MARGIN, low + 1) };
}

/** `S01E07`. */
export const episodeCode = (season: number, number: number): string =>
  `S${pad2(season)}E${pad2(number)}`;

/** `position/duration` as the 0–100 the bar paints; a missing duration is 0, never `NaN`. */
export function watchedPercent(progress: TvEpisodeProgress): number {
  if (!Number.isFinite(progress.durationSeconds) || progress.durationSeconds <= 0) return 0;
  const ratio = progress.positionSeconds / progress.durationSeconds;
  return Math.max(0, Math.min(100, Math.round(ratio * 100)));
}

/** `faltam 12 min` — the one number a «continue watching» card is worth. */
export function remainingLabel(progress: TvEpisodeProgress): string {
  const left = Math.max(0, progress.durationSeconds - progress.positionSeconds);
  if (!Number.isFinite(left) || left <= 60) return 'faltam segundos';
  return `faltam ${Math.round(left / 60)} min`;
}

/** `hoje`, `ontem`, `há 5 dias`, `em 6 dias` — how far an airdate is from now. */
export function dayDistanceLabel(at: number, now: number): string {
  const days = Math.round((at - now) / DAY_MS);
  if (days === 0) return 'hoje';
  if (days === 1) return 'amanhã';
  if (days === -1) return 'ontem';
  return days > 0 ? `em ${days} dias` : `há ${Math.abs(days)} dias`;
}

const parseInstant = (iso: string | null): number | null => {
  if (iso === null) return null;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? at : null;
};

/**
 * The episode that makes a series «recent»: the last one that aired inside the past window, else
 * the next one that airs inside the future window. A story that just released its episode is more
 * interesting than its schedule, so the aired one wins when both exist.
 */
export interface RecentHit {
  /** The aired/upcoming episode; `null` when only `series.nextEpisodeAt` carries the date. */
  episode: TvEpisode | null;
  season: number;
  number: number;
  /** Instant of that airing, in ms. */
  at: number;
  /** `true` when the instant is still in the future. */
  upcoming: boolean;
}

export function recentHitOf(
  series: TvSeriesSummary,
  episodes: readonly TvEpisode[],
  now: number,
): RecentHit | null {
  const pastWindow = RECENT_PAST_DAYS * DAY_MS;
  const futureWindow = RECENT_FUTURE_DAYS * DAY_MS;

  let aired: { episode: TvEpisode; at: number } | null = null;
  let next: { episode: TvEpisode; at: number } | null = null;

  for (const episode of episodes) {
    const at = parseInstant(episode.airDate);
    if (at === null) continue;
    if (at <= now) {
      if (now - at <= pastWindow && (aired === null || at > aired.at)) aired = { episode, at };
      continue;
    }
    if (at - now <= futureWindow && (next === null || at < next.at)) next = { episode, at };
  }

  if (aired !== null) {
    return {
      episode: aired.episode,
      season: aired.episode.season,
      number: aired.episode.number,
      at: aired.at,
      upcoming: false,
    };
  }
  if (next !== null) {
    return {
      episode: next.episode,
      season: next.episode.season,
      number: next.episode.number,
      at: next.at,
      upcoming: true,
    };
  }

  // No episode row carries the date yet (a just-tracked show): the series' schedule is the fact.
  const scheduled = parseInstant(series.nextEpisodeAt);
  if (
    scheduled !== null &&
    series.nextEpisodeNumber !== null &&
    scheduled > now &&
    scheduled - now <= futureWindow
  ) {
    return {
      episode: null,
      season: series.season,
      number: series.nextEpisodeNumber,
      at: scheduled,
      upcoming: true,
    };
  }

  return null;
}

/**
 * The episode «Continuar assistindo» points at: the **last** one with progress and `watched=false`.
 * The api's `watched` is already the verdict at `WATCHED_REMAINING_RATIO`; the front never
 * recomputes it (it would drift from the server the day the ratio changes).
 */
export function continueEpisodeOf(episodes: readonly TvEpisode[]): TvEpisode | null {
  let best: TvEpisode | null = null;
  for (const episode of episodes) {
    const progress = episode.progress;
    if (progress === null || progress.watched) continue;
    if (best === null || episode.number > best.number) best = episode;
  }
  return best;
}

const baseCard = (
  series: TvSeriesSummary,
): Pick<
  TvHomeCard,
  'id' | 'memoryId' | 'kind' | 'title' | 'cover' | 'href' | 'anilistId' | 'seriesId'
> => ({
  id: `series:${series.id}`,
  memoryId: `series:${series.id}`,
  kind: 'series',
  title: series.titleRomaji,
  // The poster, always: `bannerImage` is 16:9 art and the tile is 2:3 (see the file header).
  cover: series.coverImage,
  href: `/tv/series/${series.id}`,
  anilistId: null,
  seriesId: series.id,
});

/**
 * The same card under the id of the section that holds it. The memory id is left alone: a viewer
 * who opened «Continuar assistindo» must come back to that series' first live card, not to a
 * section-qualified id that may have moved.
 */
export const sectionCard = (section: string, card: TvHomeCard): TvHomeCard => ({
  ...card,
  id: `${section}:${card.id}`,
});

const seriesMeta = (series: TvSeriesSummary): string =>
  titleMetaCardLabel({
    format: series.format,
    year: series.year,
    episodesTotal: series.episodesTotal,
  });

export function recentCard(series: TvSeriesSummary, hit: RecentHit, now: number): TvHomeCard {
  return {
    ...baseCard(series),
    episode: episodeCode(hit.season, hit.number),
    meta: hit.episode?.title ?? seriesMeta(series),
    badge: dayDistanceLabel(hit.at, now),
    progress: null,
  };
}

export function continueCard(series: TvSeriesSummary, episode: TvEpisode): TvHomeCard {
  const progress = episode.progress;
  return {
    ...baseCard(series),
    episode: episodeCode(episode.season, episode.number),
    meta: episode.title ?? seriesMeta(series),
    badge: progress === null ? null : remainingLabel(progress),
    progress: progress === null ? null : watchedPercent(progress),
  };
}

export function libraryCard(series: TvSeriesSummary): TvHomeCard {
  return {
    ...baseCard(series),
    episode: null,
    meta: seriesMeta(series),
    badge: series.airingStatus === 'RELEASING' ? 'em exibição' : null,
    progress: null,
  };
}

/**
 * A search answer as a tile: the poster it came with (`coverImage`, never the banner), and the
 * local id it does not have yet — `seriesId` stays `null` until OK adds it.
 */
export function resultCard(anime: AnimeMetadataDTO, added: boolean): TvHomeCard {
  return {
    id: `result:${anime.anilistId}`,
    memoryId: `result:${anime.anilistId}`,
    kind: 'result',
    title: anime.titleRomaji,
    episode: null,
    meta: titleMetaCardLabel({
      format: anime.format,
      year: anime.year,
      episodesTotal: anime.episodesTotal,
    }),
    badge: added ? 'Adicionado' : 'Adicionar',
    progress: null,
    cover: anime.coverImage,
    href: null,
    anilistId: anime.anilistId,
    seriesId: null,
  };
}

export interface BuildSectionsInput {
  series: readonly TvSeriesSummary[];
  episodesById: Readonly<Record<number, readonly TvEpisode[]>>;
  now: number;
}

/**
 * The three sections, in the order the viewer asked for. A section with no card is **left out** —
 * an empty «Continuar assistindo» is the shape of a library nobody has opened yet, and an empty
 * heading is a promise the screen cannot keep. «Biblioteca» holds every series, A–Z, so it is the
 * one section that is only empty when the library is.
 */
export function buildSections({ series, episodesById, now }: BuildSectionsInput): TvHomeSection[] {
  const ordered = [...series].sort((left, right) =>
    left.titleRomaji.localeCompare(right.titleRomaji, 'pt-BR', {
      sensitivity: 'base',
      numeric: true,
    }),
  );

  const recent: Array<{ card: TvHomeCard; at: number; upcoming: boolean }> = [];
  const watching: Array<{ card: TvHomeCard; at: number }> = [];
  const library: TvHomeCard[] = [];

  for (const item of ordered) {
    const episodes = episodesById[item.id] ?? [];

    const hit = recentHitOf(item, episodes, now);
    if (hit !== null) {
      recent.push({ card: recentCard(item, hit, now), at: hit.at, upcoming: hit.upcoming });
    }

    const episode = continueEpisodeOf(episodes);
    if (episode !== null) {
      watching.push({ card: continueCard(item, episode), at: parseInstant(episode.airDate) ?? 0 });
    }

    library.push(libraryCard(item));
  }

  // Aired first (newest on top), then what is still to come (soonest first).
  recent.sort((left, right) => {
    if (left.upcoming !== right.upcoming) return left.upcoming ? 1 : -1;
    return left.upcoming ? left.at - right.at : right.at - left.at;
  });
  // The episode watched most recently is the one to resume; without a date, A–Z is the tie-break.
  watching.sort((left, right) => right.at - left.at);

  const sections: TvHomeSection[] = [];
  if (recent.length > 0) {
    sections.push({
      id: 'recent',
      title: 'Lançando recentemente',
      cards: recent.map((row) => sectionCard('recent', row.card)),
    });
  }
  if (watching.length > 0) {
    sections.push({
      id: 'continue',
      title: 'Continuar assistindo',
      cards: watching.map((row) => sectionCard('continue', row.card)),
    });
  }
  if (library.length > 0) {
    sections.push({
      id: 'library',
      title: 'Biblioteca',
      cards: library.map((card) => sectionCard('library', card)),
    });
  }
  return sections;
}

/** The typing targets of the shell: a key that belongs to a field is the field's. */
const isTypingTarget = (target: EventTarget | null): boolean => {
  if (target === null || typeof target !== 'object') return false;
  const element = target as { tagName?: unknown; isContentEditable?: unknown };
  const tag = typeof element.tagName === 'string' ? element.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return element.isContentEditable === true;
};

/** One stop of the flat ring: which section, which card inside it. */
interface FlatStop {
  id: string;
  memoryId: string;
  section: number;
  index: number;
}

export interface TvShelfPageProps {
  /**
   * The column count of the grids, when the screen must not measure them. Omitted — the app's case
   * — means "read the tracks off the painted grid"; a number exists for the tests, which run in
   * jsdom and therefore have no layout to measure (the same escape hatch `useTvFocus` offers with
   * its `columns` option).
   */
  gridColumns?: number;
}

export function TvShelfPage({ gridColumns }: TvShelfPageProps = {}): ReactElement {
  const navigate = useNavigate();
  const { search } = useLocation();
  const library = useApi((signal) => fetchSeries({ signal }));

  const series = useMemo<TvSeriesSummary[]>(
    () => (library.data ?? []).map(asTvSeries),
    [library.data],
  );

  /**
   * Episodes per series — the only way to know what is recent and what is half-watched, because
   * the list endpoint answers series rows and the per-episode facts live on the episode list.
   *
   * Read once per series, in small batches so ten of them do not open ten sockets at once, and
   * never twice: `loaded` is the ledger of what already answered. The watch for that ledger is a
   * *ref*, not state, so an answer does not re-render the page a second time.
   */
  const [episodesById, setEpisodesById] = useState<Readonly<Record<number, readonly TvEpisode[]>>>(
    {},
  );
  const loaded = useRef(new Set<number>());
  const inFlight = useRef(new Set<number>());
  const seriesKey = series.map((item) => item.id).join(',');
  // Read through a ref inside the effect: `seriesKey` is what says the list changed, and the rule
  // that the callback must depend on `series` would re-run the read on every new array of the same
  // ids (the library hands one on each reload).
  const seriesRef = useRef(series);
  seriesRef.current = series;

  useEffect(() => {
    const missing = seriesRef.current
      .map((item) => item.id)
      .filter((id) => !loaded.current.has(id) && !inFlight.current.has(id));
    if (missing.length === 0) return undefined;

    const controller = new AbortController();
    for (const id of missing) inFlight.current.add(id);

    void (async () => {
      const answers: Record<number, readonly TvEpisode[]> = {};
      for (let start = 0; start < missing.length; start += EPISODE_FANOUT) {
        const batch = missing.slice(start, start + EPISODE_FANOUT);
        const done = await Promise.all(
          batch.map(async (id): Promise<readonly [number, readonly TvEpisode[]]> => {
            try {
              const rows = await api.listEpisodes(id, {}, { signal: controller.signal });
              return [id, rows.map(asTvEpisode)] as const;
            } catch {
              // A series whose episode read failed simply does not claim a section; the library
              // card is still there and the next mount tries again.
              return [id, []] as const;
            }
          }),
        );
        for (const [id, rows] of done) {
          answers[id] = rows;
          if (rows.length > 0 || !controller.signal.aborted) loaded.current.add(id);
        }
      }
      if (controller.signal.aborted) return;
      setEpisodesById((current) => ({ ...current, ...answers }));
    })();

    return () => {
      controller.abort();
      for (const id of missing) inFlight.current.delete(id);
    };
  }, [seriesKey]);

  // ---- search -------------------------------------------------------------

  const [query, setQuery] = useState('');
  const [request, setRequest] = useState<{ term: string; immediate: boolean }>({
    term: '',
    immediate: false,
  });
  const [results, setResults] = useState<AnimeMetadataDTO[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [added, setAdded] = useState<ReadonlySet<number>>(new Set());
  const [addError, setAddError] = useState<{ anilistId: number; message: string } | null>(null);

  const term = request.term.trim();
  useEffect(() => {
    if (term.length < SEARCH_MIN_CHARS) {
      setResults([]);
      setSearching(false);
      setSearchError(null);
      return undefined;
    }

    const controller = new AbortController();
    setSearching(true);
    const timer = window.setTimeout(
      () => {
        searchAnime(term, { signal: controller.signal }).then(
          (rows) => {
            if (controller.signal.aborted) return;
            setResults(rows);
            setSearching(false);
            setSearchError(null);
          },
          (reason: unknown) => {
            if (controller.signal.aborted) return;
            setResults([]);
            setSearching(false);
            setSearchError(toApiError(reason).message);
          },
        );
      },
      request.immediate ? 0 : SEARCH_DEBOUNCE_MS,
    );

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [term, request.immediate]);

  /**
   * The overlay is open from the second character on: the panel is where «Buscando…» and «Nenhum
   * resultado» live too, so the screen answers a typed query instead of leaving the field silent
   * and the shelves looking editable.
   */
  const overlayOpen = term.length >= SEARCH_MIN_CHARS || searchError !== null;

  const onSubmitQuery = useCallback((value: string): void => {
    setQuery(value);
    setRequest({ term: value, immediate: false });
    setAddError(null);
  }, []);

  // ---- sections -----------------------------------------------------------

  // The clock is read once per render pass and never ticks: a section that reshuffles itself while
  // the viewer walks it would be worse than a badge that is one visit old.
  const now = useMemo(() => Date.now(), [seriesKey, results.length]);

  const sections = useMemo<TvHomeSection[]>(() => {
    const built = buildSections({ series, episodesById, now });

    if (results.length === 0) return built;

    // The results are the **first** section while they exist — the field is above them, and ↓ from
    // it must walk straight into what it just asked for. They render inside the overlay, but they
    // are part of the same flat ring, so one engine drives both.
    const cards = results.map((anime) =>
      sectionCard(RESULTS_SECTION, resultCard(anime, added.has(anime.anilistId))),
    );
    return [{ id: RESULTS_SECTION, title: 'Resultados', cards }, ...built];
  }, [added, episodesById, now, results, series]);

  const resultSectionIndex = sections.findIndex((section) => section.id === RESULTS_SECTION);

  // ---- the ring -----------------------------------------------------------

  const flat = useMemo<FlatStop[]>(() => {
    const stops: FlatStop[] = [];
    sections.forEach((section, sectionIndex) => {
      section.cards.forEach((card, index) => {
        stops.push({ id: card.id, memoryId: card.memoryId, section: sectionIndex, index });
      });
    });
    return stops;
  }, [sections]);

  const sectionsKey = sections
    .map((section) => `${section.id}:${section.cards.map((card) => card.id).join('|')}`)
    .join(';');

  const [focusedId, setFocusedId] = useState<string | null>(null);
  const lastCardId = useRef<string | null>(null);
  /** The card the viewer was on when the search field took over — where Escape hands it back. */
  const beforeSearch = useRef<string | null>(null);
  /** `false` until the viewer presses a key: before that, the ring follows the page, not itself. */
  const steered = useRef(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const searchBarRef = useRef<HTMLDivElement | null>(null);
  /** The page's own scrollport: `.tv-home`, which is what `scroll-padding` and the pass act on. */
  const scrollerRef = useRef<HTMLElement | null>(null);
  /** The results panel's scrollport, when the overlay is open. */
  const overlayRef = useRef<HTMLDivElement | null>(null);

  /**
   * The stop the page *wants* the ring on: the card the viewer left (a fresh document after the
   * series screen — the id is what survives), else the first card of the page, which is «Lançando
   * recentemente» when it has one and «Biblioteca» when it does not. With no card at all the ring
   * parks on the field, so the screen still has one thing OK can do.
   *
   * It is a value, not a one-shot: the sections arrive in pieces (the library first, the episode
   * reads after it), so «the first card of the page» changes a moment after the first paint. Until
   * the viewer steers, the ring follows this stop; after the first press the screen belongs to the
   * viewer and a progress read must never pull the ring back.
   */
  const defaultStop = useMemo<string | null>(() => {
    if (flat.length === 0) return null;
    const remembered = tvFocusMemory.recall(TV_SHELF_FOCUS);
    if (remembered === null) return flat[0]?.id ?? null;
    // The card it was, then the same series anywhere (a section that vanished under it: the episode
    // got finished, the row left «Continuar assistindo»), then the top of the page.
    const exact = flat.find((stop) => stop.id === remembered);
    const sameSeries = flat.find((stop) => stop.memoryId === remembered);
    return exact?.id ?? sameSeries?.id ?? flat[0]?.id ?? null;
  }, [flat]);

  useEffect(() => {
    if (defaultStop === null) {
      if (focusedId === null && !library.loading) setFocusedId(SEARCH_STOP);
      return;
    }
    if (focusedId === null) {
      setFocusedId(defaultStop);
      return;
    }
    /*
     * A ring on the field stays on the field. `defaultStop` is where the page *wants* the viewer —
     * the first card, or the one they left — and while a search is being typed the first card of the
     * page is the first *result*: without this guard the ring slid down into the answers the moment
     * they arrived, which is exactly the jump the viewer asked to lose. The field is the top of the
     * screen and only ↓ (or Escape, when there is nothing to close) leaves it.
     */
    if (focusedId === SEARCH_STOP) return;
    if (steered.current) return;
    if (focusedId !== defaultStop) setFocusedId(defaultStop);
  }, [defaultStop, focusedId, library.loading]);

  /** A card that stopped existing (a series removed, a search cleared) must not keep the ring. */
  useEffect(() => {
    if (focusedId === null || focusedId === SEARCH_STOP) return;
    if (flat.some((stop) => stop.id === focusedId)) return;
    setFocusedId(flat[0]?.id ?? SEARCH_STOP);
  }, [flat, focusedId]);

  // ---- the verbs ----------------------------------------------------------

  const focusCard = useCallback((id: string): void => {
    setFocusedId(id);
  }, []);

  const focusSearch = useCallback((): void => {
    inputRef.current?.blur();
    setFocusedId(SEARCH_STOP);
  }, []);

  const focusField = useCallback((): void => {
    // The field is reached from a card: remember it before the ring moves off it, because that id is
    // what Escape hands back — including when the field was reached with the mouse (a laptop
    // preview), where `lastCardId` is the only record of where the viewer was.
    beforeSearch.current = lastCardId.current;
    steered.current = true;
    inputRef.current?.focus();
    setFocusedId(SEARCH_STOP);
  }, []);

  const closeResults = useCallback((): void => {
    setQuery('');
    setRequest({ term: '', immediate: false });
    setResults([]);
    setSearchError(null);
    const back = beforeSearch.current;
    if (back !== null && flat.some((stop) => stop.id === back)) {
      setFocusedId(back);
      return;
    }
    focusSearch();
  }, [flat, focusSearch]);

  /**
   * `POST /api/v1/series` and the local id it mints — the one thing a search result lacks and the
   * series page needs. `mode: none` is the desktop's «Apenas adicionar»: the series enters the
   * library and the tracker queues nothing, because one OK on a remote must never start a
   * 300-episode download.
   *
   * Answers `null` with `addError` set when the api refuses, except for `409 already_tracked`: that
   * one *is* in the library, so the id is read back from the list instead of being reported as a
   * failure.
   */
  const ensureInLibrary = useCallback(
    async (anilistId: number): Promise<number | null> => {
      setAddError(null);
      try {
        const created = await addAnime(anilistId, 'none');
        setAdded((current) => new Set(current).add(anilistId));
        library.reload();
        return created.id;
      } catch (reason: unknown) {
        const error = toApiError(reason);
        if (error.status !== 409) {
          setAddError({ anilistId, message: error.message });
          return null;
        }
        setAdded((current) => new Set(current).add(anilistId));
        try {
          const rows = await fetchSeries();
          return rows.find((row) => row.anilistId === anilistId)?.id ?? null;
        } catch (reloadReason: unknown) {
          setAddError({ anilistId, message: toApiError(reloadReason).message });
          return null;
        }
      }
    },
    [library],
  );

  /** The overlay's secondary verb: add the answer and stay in the search. */
  const addOnly = useCallback(
    async (card: TvHomeCard): Promise<void> => {
      if (card.anilistId === null || added.has(card.anilistId)) return;
      await ensureInLibrary(card.anilistId);
    },
    [added, ensureInLibrary],
  );

  /**
   * OK on a result. A series page is `/tv/series/:id`, and a search answer has an AniList id but no
   * local one — so the card is added first (a `204`-style answer is not enough: the id is the
   * point), and only then does the route change. When the series is already in the list the add is
   * skipped and the known id is used.
   */
  const openResult = useCallback(
    async (card: TvHomeCard): Promise<void> => {
      if (card.anilistId === null) return;
      const anilistId = card.anilistId;
      const known = seriesRef.current.find((item) => item.anilistId === anilistId);
      const id = known?.id ?? (await ensureInLibrary(anilistId));
      if (id === null) return;
      // The way back lands on the series' first live card: the remembered id is the series, not the
      // result stop (which stops existing the moment the overlay closes).
      tvFocusMemory.remember(TV_SHELF_FOCUS, `series:${id}`);
      navigate({ pathname: `/tv/series/${id}`, search });
    },
    [ensureInLibrary, navigate, search],
  );

  const activateCard = useCallback(
    (card: TvHomeCard): void => {
      steered.current = true;
      if (card.kind === 'result') {
        void openResult(card);
        return;
      }
      if (card.href === null) return;
      // Written before leaving: the series screen hands the same card back on 461. The id is the
      // *section-qualified* one, so the way back lands on the exact card that was opened.
      tvFocusMemory.remember(TV_SHELF_FOCUS, card.id);
      // The query travels with the route: `?tv=1` is how a laptop (no webOS user agent) keeps the
      // 10-foot layout, and dropping it on the first OK would hand the series screen the mouse shell.
      navigate({ pathname: card.href, search });
    },
    [navigate, openResult, search],
  );

  const activateAt = useCallback(
    (section: number, index: number): void => {
      const card = sections[section]?.cards[index];
      if (card !== undefined) activateCard(card);
    },
    [activateCard, sections],
  );

  // -- the geometry of the grids -------------------------------------------

  /**
   * The painted container of each grid section, keyed by section id (an index would move when a
   * search inserts «Resultados» above the library). The ring reads its `grid-template-columns` at the
   * moment of the press, so a resize or a breakpoint change needs no invalidation.
   */
  const gridElements = useRef(new Map<string, HTMLElement>());
  const gridRegistrars = useRef(new Map<string, (element: HTMLElement | null) => void>());
  const registerGrid = useCallback((id: string) => {
    const cached = gridRegistrars.current.get(id);
    if (cached !== undefined) return cached;
    const assign = (element: HTMLElement | null): void => {
      if (element === null) gridElements.current.delete(id);
      else gridElements.current.set(id, element);
    };
    gridRegistrars.current.set(id, assign);
    return assign;
  }, []);

  /** How many cards one line of `sectionIndex` holds. */
  const columnsForSection = useCallback(
    (sectionIndex: number): number => {
      const section = sections[sectionIndex];
      if (section === undefined) return 1;
      if (gridColumns !== undefined) return normaliseColumns(gridColumns);
      return gridColumnsOf(gridElements.current.get(section.id) ?? null);
    },
    [gridColumns, sections],
  );

  /**
   * Where a crossing from `section` lands in `target`: the same line/column, clamped to what the
   * target holds. Never past the end — a two-card section between two ten-card ones must not leave
   * the ring on a card that does not exist.
   */
  const enterAt = useCallback(
    (target: number, fromIndex: number, fromColumns: number, direction: -1 | 1): number => {
      const section = sections[target];
      const count = section?.cards.length ?? 0;
      if (section === undefined || count === 0) return 0;
      const columns = columnsForSection(target);
      if (columns <= 1) return Math.min(fromIndex, count - 1);
      const line = direction > 0 ? 0 : lineOf(count - 1, columns);
      const column = Math.min(columnOf(fromIndex, fromColumns), columns - 1);
      return Math.min(line * columns + column, count - 1);
    },
    [columnsForSection, sections],
  );

  /** ↓ from the field: the first card of the page — or, with the overlay open, its first result. */
  const enterFromField = useCallback((): void => {
    const first = flat[0];
    if (first === undefined) return;
    // With the overlay open the shelves are behind a scrim: ↓ must not walk into them.
    if (overlayOpen && sections[first.section]?.id !== RESULTS_SECTION) return;
    focusCard(first.id);
  }, [flat, focusCard, overlayOpen, sections]);

  /**
   * ↑/↓. Two moves wear the same key, in this order: first the line inside the section (a grid row),
   * then — only at the top/bottom edge — the neighbouring section. ↑ from the very first card of the
   * page is the search field, and ↓ on the last one is the end of the page. Inside the overlay the
   * same rule applies, and the neighbour above the first result is the field.
   */
  const moveVertical = useCallback(
    (direction: -1 | 1): void => {
      if (flat.length === 0) return;
      const at =
        focusedId === null || focusedId === SEARCH_STOP
          ? -1
          : flat.findIndex((stop) => stop.id === focusedId);
      if (at < 0) {
        if (direction > 0) enterFromField();
        return;
      }

      const here = flat[at];
      if (here === undefined) return;
      const section = sections[here.section];
      if (section === undefined) return;
      const count = section.cards.length;
      const columns = columnsForSection(here.section);
      const line = lineOf(here.index, columns);
      const column = columnOf(here.index, columns);
      const lastLine = lineOf(count - 1, columns);
      const inOverlay = section.id === RESULTS_SECTION;

      if (direction < 0 && line > 0) {
        const card = section.cards[Math.min((line - 1) * columns + column, count - 1)];
        if (card !== undefined) focusCard(card.id);
        return;
      }
      if (direction > 0 && line < lastLine) {
        const card = section.cards[Math.min((line + 1) * columns + column, count - 1)];
        if (card !== undefined) focusCard(card.id);
        return;
      }

      // The overlay is a place of its own: ↓ past its last line stays there, ↑ from its first climbs.
      if (inOverlay) {
        if (direction < 0) focusSearch();
        return;
      }

      const target = sections[here.section + direction];
      if (target === undefined || target.cards.length === 0) {
        if (direction < 0 && here.section === 0) focusSearch();
        return;
      }
      const card = target.cards[enterAt(here.section + direction, here.index, columns, direction)];
      if (card !== undefined) focusCard(card.id);
    },
    [columnsForSection, enterAt, enterFromField, flat, focusCard, focusSearch, focusedId, sections],
  );

  /**
   * ←/→. Inside a grid they walk the line and stay there; at either end of a line they leave for the
   * previous/next section, keeping the position (clamped), which is what makes the whole page
   * reachable with two keys. The overlay has no neighbour: its ends are its ends.
   */
  const moveSection = useCallback(
    (direction: -1 | 1): void => {
      if (focusedId === null || focusedId === SEARCH_STOP) return;
      const at = flat.findIndex((stop) => stop.id === focusedId);
      const here = at < 0 ? undefined : flat[at];
      if (here === undefined) return;

      const section = sections[here.section];
      if (section === undefined) return;
      const count = section.cards.length;
      const columns = columnsForSection(here.section);
      if (columns > 1) {
        const column = columnOf(here.index, columns);
        const next = here.index + direction;
        const insideLine = direction > 0 ? column < columns - 1 : column > 0;
        if (insideLine && next >= 0 && next < count) {
          const card = section.cards[next];
          if (card !== undefined) focusCard(card.id);
          return;
        }
      }
      if (section.id === RESULTS_SECTION) return;

      const target = sections[here.section + direction];
      if (target === undefined || target.cards.length === 0) return;
      const card = target.cards[enterAt(here.section + direction, here.index, columns, direction)];
      if (card !== undefined) focusCard(card.id);
    },
    [columnsForSection, enterAt, flat, focusCard, focusedId, sections],
  );

  /**
   * The key handler, kept in a ref so the listener is attached once. A press that belongs to the
   * field is the field's: only ↓ (leave for the results), OK (search now) and Escape (give the ring
   * back) are read from it, which is what keeps typing on the system keyboard from walking the page.
   */
  const onKeyDown = (event: KeyboardEvent): void => {
    const action = tvActionFor(event);
    if (action === null) return;

    const typing = isTypingTarget(event.target);
    if (typing) {
      if (action === 'activate') {
        event.preventDefault();
        steered.current = true;
        setRequest({ term: query, immediate: true });
        return;
      }
      if (action === 'ArrowDown') {
        event.preventDefault();
        steered.current = true;
        enterFromField();
        return;
      }
      if (action === 'back') {
        event.preventDefault();
        steered.current = true;
        if (overlayOpen) closeResults();
        else focusSearch();
        return;
      }
      return;
    }

    event.preventDefault();
    steered.current = true;

    if (action === 'activate') {
      if (focusedId === SEARCH_STOP) {
        focusField();
        return;
      }
      if (focusedId === null) return;
      const at = flat.findIndex((stop) => stop.id === focusedId);
      const here = at < 0 ? undefined : flat[at];
      if (here !== undefined) activateAt(here.section, here.index);
      return;
    }

    if (action === 'back') {
      if (overlayOpen) {
        closeResults();
        return;
      }
      // Already on the field: nothing above it, so 461 does nothing instead of leaving the app.
      if (focusedId === SEARCH_STOP || focusedId === null) return;
      focusSearch();
      return;
    }

    if (action === 'ArrowUp' || action === 'ArrowDown') {
      moveVertical(action === 'ArrowUp' ? -1 : 1);
      return;
    }
    if (action === 'ArrowLeft' || action === 'ArrowRight') {
      moveSection(action === 'ArrowLeft' ? -1 : 1);
    }
  };
  const keyHandler = useRef(onKeyDown);
  keyHandler.current = onKeyDown;

  useEffect(() => {
    const listener = (event: KeyboardEvent): void => keyHandler.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  // One register per card id, stable for the life of the screen (React calls the ref with `null`
  // and back on every render, and a fresh closure each time would empty the registry between them).
  const cardElements = useRef(new Map<string, HTMLElement>());
  const registrars = useRef(new Map<string, (element: HTMLElement | null) => void>());
  const registerCard = useCallback((id: string) => {
    const cached = registrars.current.get(id);
    if (cached !== undefined) return cached;
    const assign = (element: HTMLElement | null): void => {
      if (element === null) cardElements.current.delete(id);
      else cardElements.current.set(id, element);
    };
    registrars.current.set(id, assign);
    return assign;
  }, []);

  useEffect(() => {
    if (focusedId === null) return;

    if (focusedId === SEARCH_STOP) {
      // Hands the bar the focus, never the field: the system keyboard must appear on OK, not when
      // the ring merely climbs here.
      const bar = searchBarRef.current;
      if (bar === null) return;
      if (document.activeElement !== inputRef.current && document.activeElement !== bar) {
        bar.focus({ preventScroll: true });
      }
      return;
    }

    lastCardId.current = focusedId;
    const element = cardElements.current.get(focusedId);
    if (element === undefined) return;
    element.focus({ preventScroll: true });

    /*
     * The pass the viewer asked for: measure where the card *is* and scroll the delta that fits it
     * inside the band the sticky bar leaves free. `preventScroll` above is what makes this the only
     * scroll of the move — the browser's own "nearest" would answer "it is on screen" for a card
     * hidden behind the bar, which is the cut at the top of the page.
     */
    const overlay = overlayRef.current;
    const inOverlay = overlay !== null && overlay.contains(element);
    const scroller = inOverlay ? overlay : scrollerRef.current;
    if (scroller === null) return;
    const rect = element.getBoundingClientRect();
    // No layout at all (jsdom, or a card that is not painted yet): nothing to measure, nothing to do.
    if (rect.height <= 0) return;
    const delta = scrollDeltaFor(rect, bandOf(scroller, inOverlay ? null : searchBarRef.current));
    if (delta === 0) return;
    if (typeof scroller.scrollBy === 'function')
      scroller.scrollBy({ top: delta, behavior: 'auto' });
    // `sectionsKey` is a dependency on purpose: a section that appears above the focused card moves
    // it down the page, and the scroll has to follow even though the stop itself did not change.
  }, [focusedId, sectionsKey]);

  const loading = library.loading && series.length === 0;
  const empty = !loading && series.length === 0 && results.length === 0;

  return (
    <section className="tv-home" aria-label="Estante da TV" ref={scrollerRef}>
      <div
        className="tv-home-search"
        role="search"
        tabIndex={-1}
        ref={searchBarRef}
        aria-label="Busca"
        data-focused={focusedId === SEARCH_STOP ? 'true' : 'false'}
        onClick={focusField}
      >
        <input
          ref={inputRef}
          className="tv-home-input"
          type="search"
          value={query}
          placeholder="Buscar anime para adicionar"
          aria-label="Buscar anime no AniList"
          // The field is reached through the ring (OK), never with Tab: a remote has no Tab.
          tabIndex={-1}
          onChange={(event) => onSubmitQuery(event.target.value)}
        />
        {searching ? (
          <span className="tv-home-search-status" role="status">
            Buscando…
          </span>
        ) : null}
      </div>

      {addError === null ? null : (
        <p className="tv-home-status" role="alert">
          Não foi possível adicionar: {addError.message}
        </p>
      )}

      {library.error === null ? null : (
        <p className="tv-home-status" role="alert">
          Não foi possível carregar a biblioteca: {library.error.message}
        </p>
      )}

      {loading ? (
        <p className="tv-home-status" role="status">
          Carregando…
        </p>
      ) : null}

      {empty ? (
        <p className="tv-home-status" role="status">
          Nada por aqui ainda. Use a busca acima para adicionar um anime.
        </p>
      ) : null}

      {sections.map((section, sectionIndex) =>
        section.id === RESULTS_SECTION ? null : (
          <section className="tv-home-section" aria-label={section.title} key={section.id}>
            <h2 className="tv-home-heading">{section.title}</h2>
            {/*
             * Every section is the same wall. The container is what the ring measures
             * (`grid-template-columns`), so it is registered by section id and never by index — a
             * search inserts «Resultados» above it and the index would move under the key.
             */}
            <div className="tv-home-grid" data-tv-grid ref={registerGrid(section.id)}>
              {section.cards.map((card, index) => (
                <TvHomeTile
                  key={card.id}
                  card={card}
                  focused={focusedId === card.id}
                  register={registerCard(card.id)}
                  onActivate={() => activateAt(sectionIndex, index)}
                />
              ))}
            </div>
          </section>
        ),
      )}

      {/*
       * The search overlay: the shelves stay mounted and dimmed under it (a scrim, not a second
       * page), so Escape puts the viewer back on the card they were reading. With no answer yet the
       * panel is where «Buscando…» and «Nenhum resultado» are said — the wall is never emptied to
       * make room for a sentence.
       */}
      {overlayOpen ? (
        <div className="tv-search-overlay" ref={overlayRef} data-overlay="true">
          <div
            className="tv-search-scrim"
            aria-hidden="true"
            onClick={closeResults}
            role="presentation"
          />
          <section className="tv-search-panel" aria-label="Resultados">
            <h2 className="tv-home-heading tv-search-heading">Resultados</h2>
            {resultSectionIndex < 0 ? (
              <p className="tv-home-status tv-search-empty" role="status">
                {searchError !== null
                  ? `A busca falhou: ${searchError}`
                  : searching
                    ? 'Buscando…'
                    : `Nenhum resultado para «${term}».`}
              </p>
            ) : (
              <div className="tv-home-grid" data-tv-grid ref={registerGrid(RESULTS_SECTION)}>
                {(sections[resultSectionIndex]?.cards ?? []).map((card, index) => (
                  <TvHomeTile
                    key={card.id}
                    card={card}
                    focused={focusedId === card.id}
                    register={registerCard(card.id)}
                    onActivate={() => activateAt(resultSectionIndex, index)}
                    onAdd={() => {
                      void addOnly(card);
                    }}
                    addDisabled={card.anilistId !== null && added.has(card.anilistId)}
                  />
                ))}
              </div>
            )}
          </section>
        </div>
      ) : null}
    </section>
  );
}

interface TvHomeTileProps {
  card: TvHomeCard;
  focused: boolean;
  register: (element: HTMLElement | null) => void;
  onActivate: () => void;
  /** The overlay's secondary verb (add without leaving). Absent on the shelves. */
  onAdd?: (() => void) | null;
  addDisabled?: boolean;
}

/**
 * One tile of a wall: the 2:3 poster, the title under it in at most two lines and — for the two live
 * sections — the episode code and the badge. The shell exists so a search result can carry a second
 * verb (the «Adicionar» chip) **beside** the tile instead of inside it: a button inside a button is
 * not a thing the DOM allows, and the chip must not steal the ring.
 */
function TvHomeTile({
  card,
  focused,
  register,
  onActivate,
  onAdd = null,
  addDisabled = false,
}: TvHomeTileProps): ReactElement {
  const label = [card.title, card.episode, card.meta, onAdd === null ? card.badge : null]
    .filter((part): part is string => part !== null && part !== '')
    .join(', ');

  return (
    <div className="tv-tile-slot">
      <button
        type="button"
        className="tv-tile"
        data-tv-card
        data-card-id={card.id}
        data-kind={card.kind}
        data-focused={focused ? 'true' : 'false'}
        tabIndex={-1}
        ref={register}
        onClick={onActivate}
        aria-label={label}
      >
        <span className="tv-tile-thumb">
          {card.cover === null ? (
            <span className="tv-tile-initials" aria-hidden="true">
              {titleInitials(card.title)}
            </span>
          ) : (
            <img src={card.cover} alt="" loading="lazy" />
          )}
          {card.progress === null ? null : (
            <span
              className="tv-tile-progress"
              role="progressbar"
              aria-label="Progresso do episódio"
              aria-valuenow={card.progress}
              aria-valuemin={0}
              aria-valuemax={100}
              style={{ width: `${card.progress}%` }}
            />
          )}
          {onAdd !== null || card.badge === null ? null : (
            <span className="tv-tile-badge" data-tone="neutral">
              {card.badge}
            </span>
          )}
        </span>
        <span className="tv-tile-title">{card.title}</span>
        {card.episode === null ? null : <span className="tv-tile-episode">{card.episode}</span>}
        {card.episode === null ? null : <span className="tv-tile-meta">{card.meta}</span>}
      </button>
      {onAdd === null ? null : (
        <button
          type="button"
          className="tv-tile-add"
          tabIndex={-1}
          onClick={onAdd}
          disabled={addDisabled}
          aria-label={`${addDisabled ? 'Adicionado' : 'Adicionar'} ${card.title}`}
        >
          {addDisabled ? 'Adicionado' : 'Adicionar'}
        </button>
      )}
    </div>
  );
}
