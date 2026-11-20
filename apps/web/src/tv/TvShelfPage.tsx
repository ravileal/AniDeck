import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { api } from '../api/client';
import { fetchSeries, titleMetaCardLabel, titleInitials } from '../api/series';
import type { AnimeMetadataDTO, EpisodeDTO, SeriesDTO } from '../api/types';
import { useApi } from '../state/useApi';
import type { TvEpisode, TvEpisodeProgress, TvSeriesSummary } from './tvSeriesApi';
import { TV_SHELF_FOCUS, tvFocusMemory } from './tvFocusMemory';
import { useTvStage } from './tvStage';
import { useTvSearch } from './tvSearch';
import { columnOf, gridColumnsOf, lineOf, tvActionFor } from './useTvFocus';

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
 * facts F5 added (`progress`, `thumbUrl`). Nothing here exists only for the television.
 *
 * Since T51 the search field is **not** on this screen: it lives inside the TV rail (`components/
 * TvRail`), where a 10-foot viewer can reach it without a bar sitting on top of the wall. Since T66 §2
 * the *answers* are this screen's: a query replaces the three shelves with one wall of the same
 * `tv-tile` cards under a «Resultados para …» heading, which is what the viewer asked for — the wall
 * answers the search, the rail only holds the field.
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
 * - at the top line ↑ leaves for the section above; ↓ on the last line enters the section below
 *   (or the end of the page);
 * - OK opens the series (`/tv/series/:id`);
 * - Escape/461 (webOS back) does nothing: the rail owns closing itself, and leaving the app is the
 *   platform's call.
 *
 * Scrolling is *this page's* job, because neither the browser nor `scrollIntoView` knows about the
 * page's own top padding: an element whose `rect.top` is 0 is "visible" to them and completely
 * hidden under it. So the page keeps its own scrollport (`.tv-home`, `overflow-y: auto`,
 * `scroll-padding-top` for any native scroll) and, after every ring move, measures the focused card
 * with `getBoundingClientRect()` and scrolls by the exact delta that puts it inside the band
 * (see `scrollDeltaFor`). `offsetTop` is never used: it is measured from the `offsetParent`, which
 * is `.tv-tile` inside `.tv-home-grid` — the number would be the card's place inside its own row.
 *
 * The focus engine lives here instead of in `useTvFocus` on purpose: that hook owns a single grid
 * and this page has three of them sharing one ring, and a press has to mean "walk this grid" or
 * "leave for the neighbour" depending on which one the viewer is in. The hook's pure geometry
 * (`columnOf`, `lineOf`) and its key vocabulary (`tvActionFor`) are reused so both screens read the
 * remote the same way.
 */

/** The window «Lançando recentemente» looks back for an episode that just aired. */
export const RECENT_PAST_DAYS = 7;

/**
 * And how far ahead it looks for the next one. Two weeks, not one: the sandbox's airing show has
 * its next episode 7 days and 4 hours away, and a show whose episode lands *next Friday* is still
 * news to a viewer standing in front of the TV tonight.
 */
export const RECENT_FUTURE_DAYS = 14;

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
   * `series` opens `/tv/series/:id`. `result` is one answer of the rail's search (T66 §2): the same
   * tile, opening `/tv/anilist/:id` — the TV preview, which is where adding lives.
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
  /** Where OK goes for a series card, and for a search result the preview route. */
  href: string | null;
  /** AniList id of a search result; `null` on a library card. */
  anilistId: number | null;
  /** The series id, so a section can be read without parsing the card id. */
  seriesId: number | null;
}

/** One stacked group of the home, in the order the page renders. */
export interface TvHomeSection {
  /** `search` is the wall a query paints in place of the three shelves (T66 §2). */
  id: 'recent' | 'continue' | 'library' | 'search';
  title: string;
  cards: TvHomeCard[];
  /** A line under the heading, before the cards: the search's status, when it has one. */
  note?: string;
}

/** A line always holds at least one card; the same floor `useTvFocus` applies to its own count. */
const normaliseColumns = (columns: number): number =>
  Number.isFinite(columns) && columns >= 1 ? Math.floor(columns) : 1;

/*
 * The column count of a section is `gridColumnsOf` (in `useTvFocus`, shared with `/tv/season`): it
 * reads the resolved `grid-template-columns` off the painted grid, so the count follows the
 * stylesheet's breakpoints — six tracks at 1920, four at 1280, three at 900 — with no second copy of
 * those numbers in the TypeScript.
 */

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
 * padding it paints. Since T51 there is no sticky bar above the wall, so the top inset is the page's
 * own padding plus the ring's breathing room.
 */
function bandOf(scroller: HTMLElement): ScrollBand {
  const rect = scroller.getBoundingClientRect();
  const view = typeof window === 'undefined' ? 0 : window.innerHeight;
  const top = Math.max(rect.top, 0);
  const bottom = view > 0 ? Math.min(rect.bottom, view) : rect.bottom;
  const style = getComputedStyle(scroller);
  const insetTop = top + px(style.paddingTop);
  const insetBottom = bottom - px(style.paddingBottom);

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
 * One answer of the rail's search as a tile of the wall (T66 §2).
 *
 * The whole point of the correction: a viewer searching on a television is looking for a **cover**,
 * so an answer is not a text row under the field — it is the same `tv-tile` the library paints, at
 * the same size, in the same three tracks, and OK opens the TV preview. The card never writes the
 * shelf's focus memory: `series:4` is a library stop, and remembering `search:…` would send the way
 * back from a preview to the top of the library.
 */
export function resultCard(anime: AnimeMetadataDTO): TvHomeCard {
  return {
    id: `search:${String(anime.anilistId)}`,
    memoryId: `anilist:${String(anime.anilistId)}`,
    kind: 'result',
    title: anime.titleRomaji,
    episode: null,
    meta: titleMetaCardLabel({
      format: anime.format,
      year: anime.year,
      episodesTotal: anime.episodesTotal,
    }),
    badge: null,
    progress: null,
    cover: anime.coverImage,
    href: `/tv/anilist/${String(anime.anilistId)}`,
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
  /**
   * The first listing answered (T46 §4): the shell's splash leaves on this signal. Called once, and
   * never on a later reload — the opening frame belongs to the first paint, not to every refresh.
   */
  onReady?: () => void;
}

export function TvShelfPage({ gridColumns, onReady }: TvShelfPageProps = {}): ReactElement {
  const navigate = useNavigate();
  const { search } = useLocation();
  const stage = useTvStage();
  const library = useApi((signal) => fetchSeries({ signal }));

  /**
   * The shell's splash leaves on the first answer (T46 §4). A reload of the library (a return from
   * the series screen) does not re-arm it: the ref remembers that this screen already opened once.
   */
  const readyReported = useRef(false);
  useEffect(() => {
    if (library.loading || readyReported.current) return;
    readyReported.current = true;
    onReady?.();
  }, [library.loading, onReady]);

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

  // ---- sections -----------------------------------------------------------

  // The clock is read once per render pass and never ticks: a section that reshuffles itself while
  // the viewer walks it would be worse than a badge that is one visit old.
  const now = useMemo(() => Date.now(), [seriesKey]);

  const sections = useMemo<TvHomeSection[]>(
    () => buildSections({ series, episodesById, now }),
    [episodesById, now, series],
  );

  const tvSearch = useTvSearch();

  /**
   * The wall a query paints in place of the shelves (T66 §2).
   *
   * One section, the search's own: same heading style, same `tv-home-grid`, same tiles — so the ring,
   * the column measurement and the scroll pass need no second path. The note under the heading is
   * the status the rail used to paint inside itself («Buscando…», the failure, «Nenhum resultado»).
   */
  const searchSection = useMemo<TvHomeSection | null>(() => {
    if (!tvSearch.active) return null;
    const note = tvSearch.searching
      ? 'Buscando…'
      : tvSearch.failed
        ? 'A busca falhou.'
        : tvSearch.results.length === 0
          ? `Nenhum resultado para «${tvSearch.query}».`
          : undefined;
    return {
      id: 'search',
      title: `Resultados para “${tvSearch.query}”`,
      cards: tvSearch.results.map(resultCard),
      note,
    };
  }, [tvSearch.active, tvSearch.failed, tvSearch.query, tvSearch.results, tvSearch.searching]);

  /** What the screen is showing right now: the shelves, or the one wall that answers a query. */
  const view = useMemo<TvHomeSection[]>(
    () => (searchSection === null ? sections : [searchSection]),
    [searchSection, sections],
  );

  // ---- the ring -----------------------------------------------------------

  const flat = useMemo<FlatStop[]>(() => {
    const stops: FlatStop[] = [];
    view.forEach((section, sectionIndex) => {
      section.cards.forEach((card, index) => {
        stops.push({ id: card.id, memoryId: card.memoryId, section: sectionIndex, index });
      });
    });
    return stops;
  }, [view]);

  const sectionsKey = view
    .map((section) => `${section.id}:${section.cards.map((card) => card.id).join('|')}`)
    .join(';');

  const [focusedId, setFocusedId] = useState<string | null>(null);
  /** `false` until the viewer presses a key: before that, the ring follows the page, not itself. */
  const steered = useRef(false);

  /** The page's own scrollport: `.tv-home`, which is what `scroll-padding` and the pass act on. */
  const scrollerRef = useRef<HTMLElement | null>(null);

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
    if (defaultStop === null) return;
    if (focusedId === null) {
      setFocusedId(defaultStop);
      return;
    }
    /*
     * With a card on the ring, the page keeps the ring on it until the viewer steers: `defaultStop`
     * is where the page *wants* the viewer (the card they left, else the first one), and a later
     * episode read that grows a section must not move it.
     */
    if (steered.current) return;
    if (focusedId !== defaultStop) setFocusedId(defaultStop);
  }, [defaultStop, focusedId]);

  /** A card that stopped existing (a series removed) must not keep the ring. */
  useEffect(() => {
    if (focusedId === null) return;
    if (flat.some((stop) => stop.id === focusedId)) return;
    setFocusedId(flat[0]?.id ?? null);
  }, [flat, focusedId]);

  /**
   * The shelf's stop, kept for the way back from a search (T66 §2).
   *
   * A query replaces the shelves, so `focusedId` stops pointing at a shelf card the moment the
   * results arrive. This ref remembers which card the viewer was on *before* that, which is what
   * "Escape puts the shelf back as it was" means in practice — the same card, and the scroll pass
   * below then brings the page back to the same offset.
   */
  const shelfStop = useRef<string | null>(null);
  useEffect(() => {
    if (tvSearch.active || focusedId === null) return;
    if (flat.some((stop) => stop.id === focusedId)) shelfStop.current = focusedId;
  }, [flat, focusedId, tvSearch.active]);

  /**
   * A query is the viewer steering the screen, and a query that just ended gives the wall back.
   *
   * Both halves matter: without the first, the page's own `defaultStop` (the first card, or the one
   * in `tvFocusMemory`) would pull the ring to the top of the library as soon as the results left;
   * without the second, a cleared search would land on whatever card happened to be first. The
   * effect is declared after the "card stopped existing" one on purpose: both answer the same
   * commit, and the stop the viewer left is the one that has to win.
   */
  const wasSearching = useRef(false);
  useEffect(() => {
    const previous = wasSearching.current;
    wasSearching.current = tvSearch.active;
    if (previous === tvSearch.active) return;
    if (tvSearch.active) {
      steered.current = true;
      return;
    }
    const back = shelfStop.current;
    if (back !== null && flat.some((stop) => stop.id === back)) setFocusedId(back);
  }, [flat, tvSearch.active]);

  // ---- the verbs ----------------------------------------------------------

  const focusCard = useCallback((id: string): void => {
    setFocusedId(id);
  }, []);

  /**
   * OK on a card. A library card opens the TV series page; a search result (T66 §2) opens the TV
   * preview at `/tv/anilist/:id`, which is where adding lives. Only the library writes the shelf's
   * focus memory — a `search:…` stop is not a place the shelf can come back to.
   */
  const activateCard = useCallback(
    (card: TvHomeCard): void => {
      steered.current = true;
      if (card.href === null) return;
      // Written before leaving: the series screen hands the same card back on 461. The id is the
      // *section-qualified* one, so the way back lands on the exact card that was opened.
      if (card.kind === 'series') tvFocusMemory.remember(TV_SHELF_FOCUS, card.id);
      // The query travels with the route: `?tv=1` is how a laptop (no webOS user agent) keeps the
      // 10-foot layout, and dropping it on the first OK would hand the series screen the mouse shell.
      navigate({ pathname: card.href, search });
    },
    [navigate, search],
  );

  const activateAt = useCallback(
    (section: number, index: number): void => {
      const card = view[section]?.cards[index];
      if (card !== undefined) activateCard(card);
    },
    [activateCard, view],
  );

  // -- the geometry of the grids -------------------------------------------

  /**
   * The painted container of each grid section, keyed by section id (an index would move if a
   * section ever appeared above the library). The ring reads its `grid-template-columns` at the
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
      const section = view[sectionIndex];
      if (section === undefined) return 1;
      if (gridColumns !== undefined) return normaliseColumns(gridColumns);
      return gridColumnsOf(gridElements.current.get(section.id) ?? null);
    },
    [gridColumns, view],
  );

  /**
   * Where a crossing from `section` lands in `target`: the same line/column, clamped to what the
   * target holds. Never past the end — a two-card section between two ten-card ones must not leave
   * the ring on a card that does not exist.
   */
  const enterAt = useCallback(
    (target: number, fromIndex: number, fromColumns: number, direction: -1 | 1): number => {
      const section = view[target];
      const count = section?.cards.length ?? 0;
      if (section === undefined || count === 0) return 0;
      const columns = columnsForSection(target);
      if (columns <= 1) return Math.min(fromIndex, count - 1);
      const line = direction > 0 ? 0 : lineOf(count - 1, columns);
      const column = Math.min(columnOf(fromIndex, fromColumns), columns - 1);
      return Math.min(line * columns + column, count - 1);
    },
    [columnsForSection, view],
  );

  /** ↓ on a page with no ring: the first card of the page. */
  const enterFromField = useCallback((): void => {
    const first = flat[0];
    if (first === undefined) return;
    focusCard(first.id);
  }, [flat, focusCard]);

  /**
   * ↑/↓. Two moves wear the same key, in this order: first the line inside the section (a grid row),
   * then — only at the top/bottom edge — the neighbouring section. ↑ on the very first line of the
   * page is the top of the page and does nothing; ↓ on the last one is the end of it.
   */
  const moveVertical = useCallback(
    (direction: -1 | 1): void => {
      if (flat.length === 0) return;
      const at = focusedId === null ? -1 : flat.findIndex((stop) => stop.id === focusedId);
      if (at < 0) {
        if (direction > 0) enterFromField();
        return;
      }

      const here = flat[at];
      if (here === undefined) return;
      const section = view[here.section];
      if (section === undefined) return;
      const count = section.cards.length;
      const columns = columnsForSection(here.section);
      const line = lineOf(here.index, columns);
      const column = columnOf(here.index, columns);
      const lastLine = lineOf(count - 1, columns);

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

      const target = view[here.section + direction];
      if (target === undefined || target.cards.length === 0) return;
      const card = target.cards[enterAt(here.section + direction, here.index, columns, direction)];
      if (card !== undefined) focusCard(card.id);
    },
    [columnsForSection, enterAt, enterFromField, flat, focusCard, focusedId, view],
  );

  /**
   * ←/→. Inside a grid they walk the line and stay there; at either end of a line they leave for the
   * previous/next section, keeping the position (clamped), which is what makes the whole page
   * reachable with two keys. The first/last section has no neighbour on its outside.
   *
   * The one exception is the left edge, and it is T66 §1: a `←` on the leftmost column belongs to the
   * rail that sits there. The grid hands the ring over (remembering the line), and `→` on a rail item
   * comes back to that line's first column. Only a screen mounted inside a shell has a rail to hand
   * it to — a page rendered alone keeps the section hop, which is the only place left for it to go.
   */
  const moveSection = useCallback(
    (direction: -1 | 1): void => {
      if (focusedId === null) return;
      const at = flat.findIndex((stop) => stop.id === focusedId);
      const here = at < 0 ? undefined : flat[at];
      if (here === undefined) return;

      const section = view[here.section];
      if (section === undefined) return;
      const count = section.cards.length;
      const columns = columnsForSection(here.section);
      const column = columnOf(here.index, columns);
      const line = lineOf(here.index, columns);

      if (direction < 0 && column === 0 && stage.hasRail) {
        handedOver.current = { section: here.section, line };
        stage.enterRail(line);
        return;
      }

      if (columns > 1) {
        const next = here.index + direction;
        const insideLine = direction > 0 ? column < columns - 1 : column > 0;
        if (insideLine && next >= 0 && next < count) {
          const card = section.cards[next];
          if (card !== undefined) focusCard(card.id);
          return;
        }
      }

      const target = view[here.section + direction];
      if (target === undefined || target.cards.length === 0) return;
      const card = target.cards[enterAt(here.section + direction, here.index, columns, direction)];
      if (card !== undefined) focusCard(card.id);
    },
    [columnsForSection, enterAt, flat, focusCard, focusedId, view, stage],
  );

  /**
   * The key handler, kept in a ref so the listener is attached once. Since T51 the field lives in the
   * rail, so this screen reads only the ring's four arrows, OK and Escape; a press that belongs to a
   * text field (the rail's search) is not the shelf's to interpret.
   *
   * Escape is the search's way out (T66 §2): while a query stands it clears it — the shelves come
   * back and the caret goes to the field, which is the one place the next query can be typed. With
   * no query there is nothing to clear and leaving the app is the platform's call.
   */
  const onKeyDown = (event: KeyboardEvent): void => {
    const action = tvActionFor(event);
    if (action === null) return;
    if (isTypingTarget(event.target)) return;
    // A press made inside the rail belongs to the rail (its items are buttons; its own listener
    // walks them), never to the wall behind it.
    const target = event.target;
    if (target instanceof Element && target.closest('[data-tv-rail]') !== null) return;

    event.preventDefault();
    steered.current = true;

    if (action === 'activate') {
      if (focusedId === null) return;
      const at = flat.findIndex((stop) => stop.id === focusedId);
      const here = at < 0 ? undefined : flat[at];
      if (here !== undefined) activateAt(here.section, here.index);
      return;
    }

    if (action === 'back') {
      if (tvSearch.active) tvSearch.clear();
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
    /*
     * A field owns the focus while it has it (T66 §2): the rail's search is a field, and the shelf
     * repaints itself under a query — stealing the caret mid-word would stop the search dead.
     */
    if (isTypingTarget(document.activeElement)) return;

    const element = cardElements.current.get(focusedId);
    if (element === undefined) return;
    element.focus({ preventScroll: true });

    /*
     * Measure where the card *is* and scroll the delta that fits it inside the page's band.
     * `preventScroll` above is what makes this the only scroll of the move — the browser's own
     * "nearest" would answer "it is on screen" for a card hidden under the page's top padding.
     */
    const scroller = scrollerRef.current;
    if (scroller === null) return;
    const rect = element.getBoundingClientRect();
    // No layout at all (jsdom, or a card that is not painted yet): nothing to measure, nothing to do.
    if (rect.height <= 0) return;
    const delta = scrollDeltaFor(rect, bandOf(scroller));
    if (delta === 0) return;
    if (typeof scroller.scrollBy === 'function')
      scroller.scrollBy({ top: delta, behavior: 'auto' });
    // `sectionsKey` is a dependency on purpose: a section that appears above the focused card moves
    // it down the page, and the scroll has to follow even though the stop itself did not change.
  }, [focusedId, sectionsKey]);

  /**
   * The line the grid handed to the rail, and the last hand-over the page has already answered
   * (T66 §1). A counter, not a callback: the rail never holds a reference to this component.
   */
  const handedOver = useRef<{ section: number; line: number } | null>(null);
  const answeredToken = useRef(0);

  /**
   * The ring comes back from the rail: `→` on a rail item lands on the leftmost card of the line
   * this grid left from. The element is focused directly as well — when the landing stop is the one
   * the ring was already on, a state update is a no-op and the browser's focus would stay in the
   * rail, which is exactly the "focus is somewhere I cannot see" the viewer reported.
   */
  useEffect(() => {
    if (stage.gridToken === answeredToken.current) return;
    answeredToken.current = stage.gridToken;
    if (stage.gridToken === 0) return;

    const handed = handedOver.current;
    handedOver.current = null;
    const section = handed === null ? undefined : view[handed.section];
    if (handed === null || section === undefined || section.cards.length === 0) {
      const first = flat[0];
      if (first === undefined) return;
      focusCard(first.id);
      cardElements.current.get(first.id)?.focus({ preventScroll: true });
      return;
    }

    const columns = columnsForSection(handed.section);
    const card = section.cards[Math.min(handed.line * columns, section.cards.length - 1)];
    if (card === undefined) return;
    focusCard(card.id);
    cardElements.current.get(card.id)?.focus({ preventScroll: true });
    // The hand-over is the counter: re-running on a data change would yank the ring without a press.
  }, [stage.gridIntent, stage.gridToken]);

  const loading = library.loading && series.length === 0;
  const empty = !loading && series.length === 0;

  return (
    <section className="tv-home" aria-label="Estante da TV" ref={scrollerRef}>
      {/* The library's own status lines belong to the library: while a query owns the wall they
          would sit above the results talking about a shelf that is not there (T66 §2). */}
      {library.error === null || tvSearch.active ? null : (
        <p className="tv-home-status" role="alert">
          Não foi possível carregar a biblioteca: {library.error.message}
        </p>
      )}

      {loading && !tvSearch.active ? (
        <p className="tv-home-status" role="status">
          Carregando…
        </p>
      ) : null}

      {empty && !tvSearch.active ? (
        <p className="tv-home-status" role="status">
          Nada por aqui ainda. Use a busca na barra lateral para adicionar um anime.
        </p>
      ) : null}

      {view.map((section, sectionIndex) => (
        <section
          className="tv-home-section"
          aria-label={section.title}
          id={`tv-section-${section.id}`}
          key={section.id}
          data-section={section.id}
        >
          <h2 className="tv-home-heading">{section.title}</h2>
          {/* The search's own line (T66 §2): «Buscando…», the failure, «Nenhum resultado». It sits
              under the heading and above the wall, which is where the viewer looks for an answer. */}
          {section.note === undefined ? null : (
            <p className="tv-home-status" role="status" data-tv-search-status>
              {section.note}
            </p>
          )}
          {/* The container is what the ring measures (`grid-template-columns`), registered by
              section id so a section inserted above never moves the key. */}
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
      ))}
    </section>
  );
}

interface TvHomeTileProps {
  card: TvHomeCard;
  focused: boolean;
  register: (element: HTMLElement | null) => void;
  onActivate: () => void;
}

/**
 * One tile of a wall: the 2:3 poster, the title under it in at most two lines and — for the two live
 * sections — the episode code and the badge. OK opens the series; the tile carries no second verb.
 */
function TvHomeTile({ card, focused, register, onActivate }: TvHomeTileProps): ReactElement {
  const label = [card.title, card.episode, card.meta, card.badge]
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
          {card.badge === null ? null : (
            <span className="tv-tile-badge" data-tone="neutral">
              {card.badge}
            </span>
          )}
        </span>
        <span className="tv-tile-title">{card.title}</span>
        {card.episode === null ? null : <span className="tv-tile-episode">{card.episode}</span>}
        {card.episode === null ? null : <span className="tv-tile-meta">{card.meta}</span>}
      </button>
    </div>
  );
}
