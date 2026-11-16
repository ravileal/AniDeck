import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, ReactElement } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  EmptyState,
  Item,
  ItemGrid,
  Modal,
  PageHeader,
  useToast,
  ViewSwitcher,
} from '@ravileal/ui';
import type { ItemGridLayout } from '@ravileal/ui';
import { Link, useNavigate } from 'react-router-dom';
import {
  fetchSeasonalAnime,
  fetchSeries,
  removeSeries,
  seasonWindowFor,
  titleInitials,
  titleMetaCardLabel,
} from '../api/series';
import { toApiError } from '../api/client';
import type { AnimeMetadataDTO, SeriesDTO } from '../api/types';
import { useApi } from '../state/useApi';
import {
  AnimeSearchCombobox,
  AnimeSearchPanel,
  SUGGESTION_MIN_CHARS,
} from './components/AnimeSearchPanel';
import type { AnimeSearchPanelHandle } from './components/AnimeSearchPanel';
import { SeriesCard } from './components/SeriesCard';
import { SeriesModeModal } from './components/SeriesModeModal';
import type { SeriesModeAction } from './components/SeriesModeModal';

/**
 * `/` — the tracked-series library (task T7.2, search moved inline in T20.2, add moved onto the
 * cover in T21.1, the mode dialog in T26.4, and T42 split the page into two columns).
 *
 * `useApi` owns the load/error/retry cycle; a local copy owns the optimistic changes, since `useApi`
 * has no setter and a removal has to disappear from the list before the next read answers. Every
 * time a reload resolves, the local copy is replaced by the api's answer.
 *
 * T42 changes the two verbs:
 * - the header input is a **combobox**: its suggestions open the preview and never add;
 * - the grid below it is the full search result, and clicking a card also only opens the preview.
 *   Adding lives on `/anilist/:id`, with the three modes, because that page is where the user reads
 *   what they are adding.
 *
 * The page is also two columns on a desktop: the library on the left and **Lançando agora** on the
 * right, the current cour's popular entries from `GET /api/v1/metadata/season`. The split is a
 * wrapping flex row instead of a media query in CSS: when the viewport cannot hold both minimums the
 * aside wraps under the grid, which is the "stacked on narrow screens" the spec asks for and keeps
 * the whole decision in this component.
 *
 * The mode dialog's open state (one dialog at a time, owned here, because `onDone` has to re-read
 * the whole library) and the airing countdown's clock (one interval for the page, so a library of 40
 * airing shows still costs one timer and one re-render per minute) stay page-level responsibilities.
 *
 * T44 adds a second dialog with the same ownership: the card's action menu reports "remove this
 * series" and the page owns the confirmation (with the "and the files?" checkbox), the write and the
 * toast. Removal is no longer a row inside the monitor dialog — the marker monitors, the menu acts.
 */

/** Gap of the gallery grid, equal on both axes so rows and columns breathe the same. */
const GRID_GAP = 20;

/** The countdown's resolution: a minute is all the label shows, so it is all it needs to tick at. */
const COUNTDOWN_TICK_MS = 60_000;

/** Minimum widths of the two columns; below their sum the aside wraps under the library. */
const LIBRARY_COLUMN_MIN_WIDTH = 560;
const SEASON_COLUMN_WIDTH = 288;

/** A `RELEASING` series with a known airing time is the only thing the countdown can render. */
const countsDown = (series: SeriesDTO): boolean =>
  (series.airingStatus ?? null) === 'RELEASING' &&
  typeof series.nextEpisodeAt === 'string' &&
  series.nextEpisodeAt !== '';

/** `1 episódio sai`, `13 episódios saem`, or the honest plural when AniList never counted (T44). */
const removedEpisodesSentence = (series: SeriesDTO): string => {
  const total = series.episodesTotal;
  if (total === null || !Number.isInteger(total) || total <= 0) {
    return 'Os episódios dela saem junto com a série.';
  }
  return `${total} ${total === 1 ? 'episódio sai' : 'episódios saem'} junto com a série.`;
};

/**
 * The card menu's removal dialog (T44).
 *
 * Two things the old flow could not say, and this one says before the write:
 *
 * - **The name and the size.** The confirmation names the series and how many episodes leave with
 *   it, so nobody deletes a season thinking they are deleting a row.
 * - **The disk is a decision, not a default.** `deleteFiles` is a checkbox that starts unchecked:
 *   the removal unlinks everything only when the user asked for it in this dialog, which is what
 *   "nada de remoção silenciosa de payload" means at the call site.
 *
 * The write belongs to the page (it owns the list and the toast); the dialog only reports the two
 * fields it collected. A failed write keeps the dialog open with the api's own sentence, because a
 * removal that failed must never look like one that worked.
 */
function RemoveSeriesDialog({
  series,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  series: SeriesDTO | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (deleteFiles: boolean) => void;
}): ReactElement {
  const [deleteFiles, setDeleteFiles] = useState(false);

  // A new target is a new decision: the previous "and the files" box must not carry over.
  useEffect(() => {
    setDeleteFiles(false);
  }, [series?.id]);

  return (
    <Modal
      open={series !== null}
      title="Remover da biblioteca"
      maxWidth={460}
      onClose={busy ? () => undefined : onClose}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <p style={{ margin: 0, lineHeight: 1.5 }}>
          {`Remover "${series?.titleRomaji ?? ''}" da biblioteca? `}
          {series === null ? '' : removedEpisodesSentence(series)}
          {deleteFiles
            ? ' Os arquivos também serão apagados do disco.'
            : ' Os arquivos continuam no disco.'}
        </p>

        <label
          style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}
        >
          <Checkbox
            size="sm"
            checked={deleteFiles}
            disabled={busy}
            onChange={(event) => setDeleteFiles(event.target.checked)}
          />
          Apagar também os arquivos do disco
        </label>

        {error === null ? null : (
          <Alert tone="danger" title="Não foi possível remover">
            {error}
          </Alert>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Cancelar
          </Button>
          <Button
            variant="danger"
            loading={busy}
            loadingLabel="Removendo"
            onClick={() => onConfirm(deleteFiles)}
          >
            Remover
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export function LibraryPage(): ReactElement {
  const toast = useToast();
  const navigate = useNavigate();
  const { data, error, loading, reload } = useApi((signal) => fetchSeries({ signal }));
  const [series, setSeries] = useState<SeriesDTO[]>([]);
  const [layout, setLayout] = useState<ItemGridLayout>('grid');
  const [term, setTerm] = useState('');
  const [searching, setSearching] = useState(false);
  const [modeSeries, setModeSeries] = useState<SeriesDTO | null>(null);
  const [removeTarget, setRemoveTarget] = useState<SeriesDTO | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const searchPanelRef = useRef<AnimeSearchPanelHandle>(null);

  /**
   * The cour the library is watching: the calendar season plus the year of the airing series when
   * there is one. Recomputed only when the library changes, so the seasonal read does not re-run on
   * every render (and every countdown tick).
   */
  const seasonWindow = useMemo(() => seasonWindowFor(series), [series]);
  const seasonal = useApi(
    (signal) => fetchSeasonalAnime(seasonWindow, { signal }),
    [seasonWindow.season, seasonWindow.year],
  );

  const handleLayoutChange = useCallback((next: ItemGridLayout): void => {
    setLayout(next);
  }, []);

  useEffect(() => {
    if (data !== null) setSeries(data);
  }, [data]);

  const ticking = series.some(countsDown);

  useEffect(() => {
    if (!ticking) return;
    // Re-read the clock as soon as there is something to count down to, so a freshly loaded
    // library does not show a stale minute until the first tick.
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), COUNTDOWN_TICK_MS);
    return () => clearInterval(timer);
  }, [ticking]);

  const handleOpenMode = useCallback((target: SeriesDTO): void => {
    setModeSeries(target);
  }, []);

  const handleCloseMode = useCallback((): void => {
    setModeSeries(null);
  }, []);

  const handleModeDone = useCallback(
    (action: SeriesModeAction): void => {
      setModeSeries(null);

      if (action === 'follow') {
        toast.showToast({
          title: 'Acompanhando futuros episódios',
          description: 'Os episódios novos entram na fila sozinhos',
          tone: 'success',
        });
      } else if (action === 'add-only') {
        toast.showToast({
          title: 'Série mantida na biblioteca',
          description: 'Sem download e sem acompanhamento',
          tone: 'neutral',
        });
      }
      // `download-all`/`download-rest` already toasted the queue report from the dialog, which is
      // the only place that knows how many episodes the call queued.

      reload();
    },
    [reload, toast],
  );

  /**
   * The card menu's removal (T44): the page owns the dialog, the write and the toast; the card only
   * says which series the user picked. `deleteFiles` comes from the dialog's checkbox and is passed
   * through untranslated, so "and the files" is always the user's sentence, never a default.
   */
  const handleOpenRemove = useCallback((target: SeriesDTO): void => {
    setRemoveError(null);
    setRemoveTarget(target);
  }, []);

  const handleCloseRemove = useCallback((): void => {
    if (removing) return;
    setRemoveTarget(null);
    setRemoveError(null);
  }, [removing]);

  const handleConfirmRemove = useCallback(
    (deleteFiles: boolean): void => {
      const target = removeTarget;
      if (target === null || removing) return;

      setRemoving(true);
      setRemoveError(null);

      void removeSeries(target.id, { deleteFiles }).then(
        () => {
          setRemoving(false);
          setRemoveTarget(null);
          // The row leaves now: the DELETE already happened, and a grid that keeps a removed series
          // until the next read is the one thing the user would call broken. The reload reconciles
          // the rest of the list with the api, never re-adding the row it already answered without.
          setSeries((current) => current.filter((item) => item.id !== target.id));
          toast.showToast({
            title: 'Série removida',
            description: deleteFiles
              ? `${target.titleRomaji} · arquivos apagados`
              : `${target.titleRomaji} · arquivos mantidos`,
            tone: 'success',
          });
          reload();
        },
        (reason: unknown) => {
          setRemoving(false);
          setRemoveError(toApiError(reason).message);
        },
      );
    },
    [reload, removeTarget, removing, toast],
  );

  const handleSearchingChange = useCallback((next: boolean): void => {
    setSearching(next);
  }, []);

  const handleSearchSubmit = useCallback((): void => {
    searchPanelRef.current?.submitNow();
  }, []);

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    handleSearchSubmit();
  };

  /** T42: a suggestion is an entry, not an action — it opens the preview. */
  const handleSuggestion = useCallback(
    (anime: AnimeMetadataDTO): void => {
      navigate(`/anilist/${anime.anilistId}`);
    },
    [navigate],
  );

  const showInitialLoading = loading && series.length === 0 && error === null;

  const renderSeries = (item: SeriesDTO): ReactElement => (
    <SeriesCard
      series={item}
      layout={layout}
      now={now}
      onOpenMode={handleOpenMode}
      onRemove={handleOpenRemove}
    />
  );

  const renderSeasonal = (anime: AnimeMetadataDTO): ReactElement => (
    <Item
      variant="poster"
      size="sm"
      media={{
        src: anime.coverImage,
        initials: titleInitials(anime.titleRomaji),
        alt: '',
      }}
      title={anime.titleRomaji}
      {...(anime.titleEnglish === null || anime.titleEnglish === ''
        ? {}
        : { subtitle: anime.titleEnglish })}
      meta={titleMetaCardLabel(anime)}
      href={`/anilist/${anime.anilistId}`}
      renderLink={({ href, className, children }) => (
        <Link to={href} className={className}>
          {children}
        </Link>
      )}
    />
  );

  return (
    <section className="library-page" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <PageHeader
        title={`${series.length} ${series.length === 1 ? 'série' : 'séries'}`}
        subtitle="Biblioteca, lançamentos e fila de downloads"
        actions={
          <div className="library-toolbar">
            <form role="search" className="library-search" onSubmit={handleFormSubmit}>
              <AnimeSearchCombobox
                value={term}
                onChange={setTerm}
                onSubmit={handleSearchSubmit}
                onSelect={handleSuggestion}
              />
            </form>
            <ViewSwitcher
              value={layout}
              onChange={handleLayoutChange}
              layouts={['grid', 'list']}
              storageKey="anime-tracker:library-layout"
              labels={{ grid: 'Grade', list: 'Lista' }}
              size="md"
              ariaLabel="Formato da biblioteca"
            />
          </div>
        }
      />

      {term.trim().length >= SUGGESTION_MIN_CHARS || searching ? (
        <AnimeSearchPanel
          ref={searchPanelRef}
          term={term}
          onSearchingChange={handleSearchingChange}
        />
      ) : null}

      <div
        className="library-columns"
        style={{ display: 'flex', flexWrap: 'wrap', gap: 24, alignItems: 'flex-start' }}
      >
        <div
          className="library-main"
          style={{
            flex: `1 1 ${LIBRARY_COLUMN_MIN_WIDTH}px`,
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          {error !== null ? (
            <Alert
              tone="danger"
              title="Não foi possível carregar a biblioteca"
              action={
                <Button variant="secondary" size="sm" onClick={reload}>
                  Tentar novamente
                </Button>
              }
            >
              {error.message}
            </Alert>
          ) : null}

          {showInitialLoading ? (
            <div role="status" aria-label="Carregando biblioteca">
              <ItemGrid
                items={series}
                layout={layout}
                getKey={(item) => item.id}
                gap={GRID_GAP}
                loading
                renderItem={renderSeries}
              />
            </div>
          ) : series.length > 0 || (error === null && !loading) ? (
            <div role="group" aria-label="Séries acompanhadas">
              <ItemGrid
                items={series}
                layout={layout}
                getKey={(item) => item.id}
                gap={GRID_GAP}
                renderItem={renderSeries}
                empty={
                  <EmptyState
                    title="Nenhuma série na biblioteca"
                    description="Adicione um anime pela busca do AniList para começar a acompanhar episódios."
                  />
                }
              />
            </div>
          ) : null}
        </div>

        <aside
          aria-label="Lançando agora"
          style={{
            flex: `0 1 ${SEASON_COLUMN_WIDTH}px`,
            minWidth: 240,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div>
            <h2 style={{ margin: 0, fontSize: 16 }}>Lançando agora</h2>
            <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--muted)' }}>
              {`Temporada ${seasonWindow.season.toLowerCase()} de ${seasonWindow.year}`}
            </p>
          </div>

          {seasonal.error !== null ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span style={{ fontSize: 13, color: 'var(--muted)' }}>
                Não foi possível carregar os lançamentos.
              </span>
              <Button variant="secondary" size="sm" onClick={seasonal.reload}>
                Tentar novamente
              </Button>
            </div>
          ) : seasonal.loading && (seasonal.data ?? []).length === 0 ? (
            <div role="status" aria-label="Carregando lançamentos">
              <ItemGrid
                items={[]}
                layout="grid"
                columns={2}
                gap={12}
                renderItem={renderSeasonal}
                loading
                skeletonCount={4}
              />
            </div>
          ) : (seasonal.data ?? []).length > 0 ? (
            <ItemGrid
              items={seasonal.data ?? []}
              layout="grid"
              columns={2}
              gap={12}
              getKey={(anime) => anime.anilistId}
              renderItem={renderSeasonal}
            />
          ) : (
            <span style={{ fontSize: 13, color: 'var(--muted)' }}>
              Nenhum lançamento para esta temporada.
            </span>
          )}
        </aside>
      </div>

      <SeriesModeModal series={modeSeries} onClose={handleCloseMode} onDone={handleModeDone} />

      <RemoveSeriesDialog
        series={removeTarget}
        busy={removing}
        error={removeError}
        onClose={handleCloseRemove}
        onConfirm={handleConfirmRemove}
      />
    </section>
  );
}
