import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { toApiError } from '../api/client';
import {
  addAnimeToLibrary,
  currentSeasonWindow,
  fetchSeasonalAnime,
  fetchSeries,
  nextSeasonWindow,
  titleInitials,
  titleMetaCardLabel,
} from '../api/series';
import type { AnimeMetadataDTO, MediaSeason } from '../api/types';
import { useApi } from '../state/useApi';
import { useTvReady } from './TvShellPage';

/**
 * `/tv/season` — «Lançamentos» (T51 §3).
 *
 * The rail's fourth item is **not** a section of the library: it is the cour itself. The screen asks
 * the same discovery route the desktop's Temporada tab uses
 * (`GET /api/v1/metadata/season?season=&year=&limit=`) and paints **every** entry the cour lists,
 * whether the tracker has it or not — that is the whole point of the entry. Two consequences shape
 * everything below:
 *
 * - **No popularity filter and no silent cut.** The api asks AniList for the route's own maximum page
 *   (`TV_SEASON_LIMIT`, AniList's `perPage` ceiling) and the screen *pages* through that answer
 *   twelve at a time with an explicit pager. Nothing is dropped because it is not popular, and
 *   nothing is unreachable because it fell past the first screenful.
 * - **Ownership is visible, and the add verb disappears.** The library is read once and joined by
 *   `anilistId`; an entry already tracked paints a «Na biblioteca» badge and has **no** add button,
 *   while an untracked one offers "Adicionar". A successful add joins the set immediately, so the
 *   button goes away the moment the api answered.
 *
 * "Airing today" is `status === 'RELEASING'` — a show whose cour is running. The weekday of its next
 * episode is not a reason to hide it from the season: the desktop's «lançando hoje» filter is a
 * different question, and this screen is the catalogue. The next-cour toggle drops the filter
 * entirely, because nothing in the next cour has started.
 *
 * An entry opens the TV preview (`/tv/anilist/:id`), never the desktop page, and never mints a series
 * row: adding is the explicit second verb here (mode `future`, the same one the desktop season page
 * uses), and the preview remains the place that asks which mode.
 */

/**
 * How many entries one request asks for: AniList's own `perPage` ceiling, which the api clamps to.
 * The screen pages the answer instead of pretending the cour is smaller than it is.
 */
export const TV_SEASON_LIMIT = 30;

/** How many tiles one page of the screen paints. */
export const TV_SEASON_PAGE_SIZE = 12;

export type TvSeasonTab = 'current' | 'next';

/** The two halves of the calendar, named the way a viewer reads them. */
export const TV_SEASON_TABS: Readonly<Record<TvSeasonTab, string>> = Object.freeze({
  current: 'Temporada atual',
  next: 'Próxima temporada',
});

const SEASON_LABELS: Record<MediaSeason, string> = {
  WINTER: 'Inverno',
  SPRING: 'Primavera',
  SUMMER: 'Verão',
  FALL: 'Outono',
};

/** The window a tab asks the route for; the calendar is the only clock in the decision. */
export function seasonWindowFor(
  tab: TvSeasonTab,
  now: Date = new Date(),
): {
  season: MediaSeason;
  year: number;
} {
  return tab === 'current' ? currentSeasonWindow(now) : nextSeasonWindow(now);
}

/** `Verão de 2026` — the line under the title. */
export function seasonWindowLabel(window: { season: MediaSeason; year: number }): string {
  return `${SEASON_LABELS[window.season]} de ${window.year}`;
}

/**
 * The entries a tab paints.
 *
 * The current cour keeps only what is on air right now (`RELEASING`): a finished show that AniList
 * still lists in the cour is not «lançando». The next cour keeps everything the route answered —
 * it has not started, so "airing" cannot be the filter.
 */
export function seasonEntries(
  tab: TvSeasonTab,
  entries: readonly AnimeMetadataDTO[],
): AnimeMetadataDTO[] {
  if (tab === 'next') return [...entries];
  return entries.filter((anime) => anime.status === 'RELEASING');
}

/** One page of `entries`, clamped so a shrinking list never paints an empty page. */
export function pageOf<T>(entries: readonly T[], page: number, size = TV_SEASON_PAGE_SIZE): T[] {
  const pages = Math.max(1, Math.ceil(entries.length / size));
  const safe = Math.min(Math.max(page, 0), pages - 1);
  return entries.slice(safe * size, safe * size + size);
}

export function TvSeasonPage(): ReactElement {
  const navigate = useNavigate();
  const { search } = useLocation();
  const [tab, setTab] = useState<TvSeasonTab>('current');
  const [page, setPage] = useState(0);
  const [adding, setAdding] = useState<number | null>(null);
  const [added, setAdded] = useState<readonly number[]>([]);
  const [addError, setAddError] = useState<string | null>(null);
  // One clock for the mount: a cour and a calendar day do not change while the screen is open.
  const [now] = useState(() => new Date());
  const ready = useTvReady();

  const window = seasonWindowFor(tab, now);
  const seasonal = useApi(
    (signal) => fetchSeasonalAnime(window, { signal }, TV_SEASON_LIMIT),
    [tab],
  );
  const library = useApi((signal) => fetchSeries({ signal }));

  /**
   * The shell's splash leaves on the first answer: this screen is a `/tv` destination too, and a
   * viewer who deep-links to /tv/season must not stare at the opening frame for a full second.
   */
  const reported = useRef(false);
  useEffect(() => {
    if (reported.current || seasonal.loading) return;
    reported.current = true;
    ready();
  }, [ready, seasonal.loading]);

  const tracked = useMemo(
    () => new Set((library.data ?? []).map((series) => series.anilistId)),
    [library.data],
  );
  const addedSet = useMemo(() => new Set(added), [added]);

  const entries = useMemo(() => seasonEntries(tab, seasonal.data ?? []), [seasonal.data, tab]);
  const pages = Math.max(1, Math.ceil(entries.length / TV_SEASON_PAGE_SIZE));
  const safePage = Math.min(page, pages - 1);
  const visible = pageOf(entries, safePage);

  const handleAdd = useCallback(
    (anime: AnimeMetadataDTO): void => {
      if (adding !== null) return;
      setAdding(anime.anilistId);
      setAddError(null);
      void addAnimeToLibrary(anime.anilistId, 'future').then(
        () => {
          setAdding(null);
          setAdded((current) =>
            current.includes(anime.anilistId) ? current : [...current, anime.anilistId],
          );
        },
        (reason: unknown) => {
          setAdding(null);
          setAddError(toApiError(reason).message);
        },
      );
    },
    [adding],
  );

  const openPreview = useCallback(
    (anime: AnimeMetadataDTO): void => {
      navigate({ pathname: `/tv/anilist/${anime.anilistId}`, search });
    },
    [navigate, search],
  );

  const emptyLabel =
    tab === 'current'
      ? 'Nenhum anime em exibição nesta temporada.'
      : 'O AniList ainda não listou animes para a próxima temporada.';

  return (
    <section className="tv-home tv-season" aria-label="Lançamentos" data-tv-season>
      <header className="tv-season-head">
        <div className="tv-season-titles">
          <h2 className="tv-home-heading">Lançamentos</h2>
          <p className="tv-season-subtitle">
            {`${seasonWindowLabel(window)} · todos os animes da temporada, estejam na biblioteca ou não`}
          </p>
        </div>
        <div className="tv-season-tabs" role="group" aria-label="Temporada">
          {(Object.keys(TV_SEASON_TABS) as TvSeasonTab[]).map((id) => (
            <button
              key={id}
              type="button"
              className="tv-season-tab"
              data-active={tab === id ? 'true' : 'false'}
              aria-pressed={tab === id}
              onClick={() => {
                setTab(id);
                setPage(0);
              }}
            >
              {TV_SEASON_TABS[id]}
            </button>
          ))}
        </div>
      </header>

      {addError === null ? null : (
        <p className="tv-home-status" role="alert">
          Não foi possível adicionar à biblioteca: {addError}
        </p>
      )}

      {seasonal.error === null ? null : (
        <p className="tv-home-status" role="alert">
          Não foi possível carregar a temporada: {seasonal.error.message}
        </p>
      )}

      {seasonal.loading && entries.length === 0 ? (
        <p className="tv-home-status" role="status">
          Carregando…
        </p>
      ) : null}

      {!seasonal.loading && entries.length === 0 ? (
        <p className="tv-home-status" role="status">
          {emptyLabel}
        </p>
      ) : null}

      {visible.length === 0 ? null : (
        <div className="tv-home-grid" data-tv-grid data-tv-season-grid>
          {visible.map((anime) => {
            const owned = tracked.has(anime.anilistId) || addedSet.has(anime.anilistId);
            const busy = adding === anime.anilistId;
            const meta = titleMetaCardLabel({
              format: anime.format,
              year: anime.year,
              episodesTotal: anime.episodesTotal,
            });
            return (
              <div className="tv-tile-slot tv-season-slot" key={anime.anilistId}>
                <button
                  type="button"
                  className="tv-tile"
                  data-tv-card
                  data-card-id={`season:${anime.anilistId}`}
                  data-owned={owned ? 'true' : 'false'}
                  onClick={() => openPreview(anime)}
                  aria-label={[anime.titleRomaji, meta].filter(Boolean).join(', ')}
                >
                  <span className="tv-tile-thumb">
                    {anime.coverImage === null ? (
                      <span className="tv-tile-initials" aria-hidden="true">
                        {titleInitials(anime.titleRomaji)}
                      </span>
                    ) : (
                      <img src={anime.coverImage} alt="" loading="lazy" />
                    )}
                    {owned ? (
                      <span className="tv-season-owned" data-tv-season-owned>
                        Na biblioteca
                      </span>
                    ) : null}
                  </span>
                  <span className="tv-tile-title">{anime.titleRomaji}</span>
                  <span className="tv-tile-meta">{meta}</span>
                </button>
                {owned ? null : (
                  <button
                    type="button"
                    className="tv-season-add"
                    data-tv-season-add={anime.anilistId}
                    disabled={adding !== null && !busy}
                    onClick={() => handleAdd(anime)}
                    aria-label={`Adicionar ${anime.titleRomaji} à biblioteca`}
                  >
                    {busy ? 'Adicionando…' : 'Adicionar'}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {pages <= 1 ? null : (
        <nav className="tv-season-pager" aria-label="Páginas da temporada">
          <button
            type="button"
            className="tv-season-page"
            disabled={safePage === 0}
            onClick={() => setPage(safePage - 1)}
          >
            Anterior
          </button>
          <span className="tv-season-page-count" role="status">
            {`Página ${safePage + 1} de ${pages}`}
          </span>
          <button
            type="button"
            className="tv-season-page"
            disabled={safePage >= pages - 1}
            onClick={() => setPage(safePage + 1)}
          >
            Próxima
          </button>
        </nav>
      )}
    </section>
  );
}
