import type { TvEpisode, TvSeriesSummary } from '../tvSeriesApi';

/**
 * What the home paints, as values: one card, one section.
 *
 * The shelf screen used to declare both interfaces in the middle of a 1 239-line component, which
 * meant that everything reading a card (the builders, the ring, the tile) also imported the screen.
 * They live here instead, and `TvShelfPage` re-exports them so an existing importer keeps working.
 */

/** The three shelves, in the order the viewer asked for. */
export type ShelfId = 'recent' | 'continue' | 'library';

/** `search` is the wall a query paints in place of the three shelves (T66 §2). */
export type TvSectionId = ShelfId | 'search';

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
  /**
   * The series' own summary (`TV · 2018 · 13 eps`), the same three facts on a search result, or the
   * episode's title on a «Lançando recentemente» card — `''` when the episode carries no title, so
   * the small card prints no third line of series facts wearing the episode's clothes.
   */
  meta: string;
  /**
   * The library tile's second line under the cover: `7.7 · LIDENFILMS` on the mobile shelf. `null`
   * everywhere else and whenever neither score nor studio is known.
   */
  submeta?: string | null;
  /** `em exibição`, `há 5 dias`, `faltam 12 min`, `Adicionar`… */
  badge: string | null;
  /** 0–100 while the card is a half-watched episode; `null` everywhere else. */
  progress: number | null;
  /** `coverImage` only — the 2:3 poster; a banner cropped into 2:3 is the «only the hair» bug. */
  cover: string | null;
  /** The band's art: `bannerImage` when the series has one, the poster otherwise — never a tile's. */
  wide: string | null;
  /**
   * The episode card's 16:9 still (`thumbUrl`); `null` on every card that is not an episode. A
   * missing still falls back to the series' `wide` art, which is the same 16:9 shape.
   */
  still: string | null;
  /** Where OK goes for a series card, and for a search result the preview route. */
  href: string | null;
  /** AniList id of a search result; `null` on a library card. */
  anilistId: number | null;
  /** The series id, so a section can be read without parsing the card id. */
  seriesId: number | null;
  /**
   * The episode the card is about, when it names one («Lançando recentemente» and «Continuar
   * assistindo»): OK reads `/api/v1/episodes/:id/playback` and opens the player for *this*
   * episode. `null` on a plain library/results card, whose OK opens the series.
   */
  episodeId?: number | null;
  /** The episode's coordinates, for the player bar's label; `null` when the card has no episode. */
  season?: number | null;
  number?: number | null;
}

/** One way out of a search that found nothing: a labelled route the ring can reach. */
export interface TvEmptyAction {
  /** Stable id of the action, the ring's stop when the empty state is painted. */
  id: string;
  label: string;
  /** The one line under the label: what choosing it does. */
  description: string;
  /** The route the action opens. */
  to: string;
}

/**
 * The empty answer of a standing query (run anime-tracker-ui-v6, defect 11).
 *
 * Zero results used to be a note under a heading and nothing else — a dead end for a remote. The
 * state now carries its own two actions as **values**, so the wall renders them without inventing a
 * route or reaching for the page's router.
 */
export interface TvEmptyState {
  /** The sentence under the heading, after the status note. */
  text: string;
  actions: TvEmptyAction[];
}

/** One stacked group of the home, in the order the page renders. */
export interface TvHomeSection {
  id: TvSectionId;
  title: string;
  cards: TvHomeCard[];
  /** A line under the heading, before the cards: the search's status, when it has one. */
  note?: string;
  /**
   * The ways out a query with no answer offers, in reading order. Present only on the search
   * section with a standing query and zero results; the section then paints these instead of tiles.
   */
  empty?: TvEmptyState;
  /**
   * The section is waiting for its cards: the mode's one `TvLoading` block is painted under the
   * heading, with this label (operator's correction 10, run anime-tracker-ui-v5). A section paints
   * either this or `note`, never both.
   */
  loading?: string;
  /**
   * What the section paints: `band` is the wide «Continue assistindo» card (one entry at a time,
   * ←/→ page it), `episode` is the 16:9 still carousel, and a missing kind is the poster carousel.
   */
  kind?: 'band' | 'episode' | 'row';
}

/** What `shelfRows` needs: the library, the per-series episodes and the one clock of the pass. */
export interface ShelfInput {
  series: readonly TvSeriesSummary[];
  episodesById: Readonly<Record<number, readonly TvEpisode[]>>;
  /** The instant every badge is measured from — read once per render, never a ticking clock. */
  now: number;
}
