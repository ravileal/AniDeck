import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  ConfirmModal,
  DataTable,
  Dropdown,
  EmptyState,
  Section,
  Skeleton,
  Switch,
  useToast,
} from '@ravileal/ui';
import type { DataTableColumn, DropdownOption } from '@ravileal/ui';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, toApiError } from '../api/client';
import { fetchCoverage, fetchReleases } from '../api/releases';
import { titleInitials, titleMetaLabel } from '../api/series';
import type {
  CoverageDTO,
  CoverageEpisodeDTO,
  EpisodeDTO,
  ReleaseDTO,
  SeriesDetailDTO,
  SeriesRelationDTO,
} from '../api/types';
import { useApi } from '../state/useApi';
import { ReleaseTable } from './components/ReleaseTable';

/**
 * `/series/:id` — series detail, episode list and live release search (task T7.3).
 *
 * The page owns three independent pieces of state: the series (with an optimistic monitor toggle),
 * the season/episode selection, and the delete confirmation. Releases live in `ReleaseSection`,
 * which mounts only when a selection exists, so the `useApi` hook never has to invent a request.
 *
 * The release list is fetched automatically for the first episode on mount — that is the screen's
 * purpose — and again on every selector change (`GET …/releases?season&episode`).
 */

export interface ReleaseSectionProps {
  seriesId: number;
  season: number;
  episode: number;
  /**
   * Called once per completed release load (task T9.9). The parent uses it as a refetch trigger for
   * the coverage column — the only moment the database can have gained rows for this selection.
   */
  onLoaded?: (count: number) => void;
}

/** Releases for one selection; remounted by `key` on change, so old data never flashes. */
export function ReleaseSection({
  seriesId,
  season,
  episode,
  onLoaded,
}: ReleaseSectionProps): ReactElement {
  const { data, error, loading, reload } = useApi(
    (signal) => fetchReleases(seriesId, { season, episode }, { signal }),
    [seriesId, season, episode],
  );

  const reportedRef = useRef<ReleaseDTO[] | null>(null);
  useEffect(() => {
    if (data === null || reportedRef.current === data) return;
    reportedRef.current = data;
    onLoaded?.(data.length);
  }, [data, onLoaded]);

  return (
    <Section
      title="Lançamentos"
      subtitle={`T${season} · E${episode}`}
      actions={
        <Button size="sm" variant="secondary" onClick={reload}>
          Atualizar
        </Button>
      }
    >
      {error !== null ? (
        <Alert
          tone="danger"
          title="Não foi possível buscar lançamentos"
          action={
            <Button size="sm" variant="secondary" onClick={reload}>
              Tentar novamente
            </Button>
          }
        >
          {error.message}
        </Alert>
      ) : null}

      {loading && data === null ? (
        <div role="status" aria-label="Buscando lançamentos">
          <Skeleton width="100%" height={160} />
        </div>
      ) : data !== null && data.length > 0 ? (
        <ReleaseTable releases={data} />
      ) : data !== null && !loading ? (
        <EmptyState
          title="Nenhum lançamento encontrado"
          description="Os indexadores habilitados não retornaram resultados para este episódio."
        />
      ) : null}
    </Section>
  );
}

/**
 * `Lançamentos` cell (task T9.9): accepted releases win, any other release is a warning, and no
 * stored release is a muted dash. Unknown coverage (still loading, failed, other season) is a dash
 * too — the badge is an aid, never a gate.
 */
const coverageCell = (entry: CoverageEpisodeDTO | undefined): ReactElement => {
  if (entry === undefined || entry.releaseCount === 0) {
    return <span style={{ color: 'var(--muted)' }}>—</span>;
  }

  if (entry.acceptedCount > 0) {
    const approved = entry.acceptedCount === 1 ? '1 aprovado' : `${entry.acceptedCount} aprovados`;
    const label =
      entry.releaseCount > entry.acceptedCount ? `${approved} · ${entry.releaseCount}` : approved;
    return <Badge tone="success">{label}</Badge>;
  }

  return (
    <Badge tone="warning" variant="soft">
      {entry.releaseCount} sem aprovado
    </Badge>
  );
};

const episodeButtonStyle = {
  background: 'none',
  border: 0,
  padding: 0,
  font: 'inherit',
  color: 'var(--link, #4f8cff)',
  cursor: 'pointer',
  textDecoration: 'underline',
} as const;

const buildEpisodeColumns = (
  coverage: ReadonlyMap<number, CoverageEpisodeDTO>,
  onSelect: (episode: EpisodeDTO) => void,
): DataTableColumn<EpisodeDTO>[] => [
  {
    key: 'number',
    header: 'Episódio',
    width: 110,
    // A real button keeps the row keyboard-reachable; the row itself is clickable through the table.
    render: (episode) => (
      <button type="button" style={episodeButtonStyle} onClick={() => onSelect(episode)}>
        {`E${String(episode.number).padStart(2, '0')}`}
      </button>
    ),
  },
  {
    key: 'title',
    header: 'Título',
    render: (episode) => episode.title ?? `Episódio ${episode.number}`,
  },
  {
    key: 'hasFile',
    header: 'Arquivo',
    align: 'center',
    render: (episode) => (
      <Badge tone={episode.hasFile ? 'success' : 'neutral'} variant="soft">
        {episode.hasFile ? 'Com arquivo' : 'Sem arquivo'}
      </Badge>
    ),
  },
  {
    key: 'coverage',
    header: 'Lançamentos',
    align: 'center',
    render: (episode) => coverageCell(coverage.get(episode.number)),
  },
];

const headerStyle = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 16,
  alignItems: 'flex-start',
} as const;

const coverStyle = {
  width: 96,
  height: 136,
  borderRadius: 8,
  objectFit: 'cover',
  flexShrink: 0,
  background: 'var(--ui-surface-2)',
} as const;

const coverFallbackStyle = {
  ...coverStyle,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: 'var(--muted)',
  fontSize: 24,
  fontWeight: 700,
} as const;

const RELATION_LABELS: Record<string, string> = {
  SEQUEL: 'Sequência',
  PREQUEL: 'Predecessora',
};

const relationListStyle = {
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  color: 'var(--muted)',
  fontSize: 13,
} as const;

/**
 * Sequel rows first, then prequels, capped at four. Only the two relation types the detail screen
 * can act on are rendered; AniList's other edges (side story, alternative, adaptation) would turn
 * the header into a second synonym dump.
 */
export const orderedRelations = (relations: SeriesRelationDTO[]): SeriesRelationDTO[] =>
  [
    ...relations.filter((relation) => relation.relationType === 'SEQUEL'),
    ...relations.filter((relation) => relation.relationType === 'PREQUEL'),
  ].slice(0, 4);

export function SeriesPage(): ReactElement {
  const toast = useToast();
  const navigate = useNavigate();
  const params = useParams<{ id: string }>();
  const seriesId = Number(params.id ?? '');
  const validId = Number.isInteger(seriesId) && seriesId > 0;

  const { data, error, loading, reload } = useApi<SeriesDetailDTO | null>(
    (signal) => (validId ? api.getSeries(seriesId, { signal }) : Promise.resolve(null)),
    [seriesId, validId],
  );

  const [series, setSeries] = useState<SeriesDetailDTO | null>(null);
  const [season, setSeason] = useState<number | null>(null);
  const [episode, setEpisode] = useState<number | null>(null);
  const [pendingOnly, setPendingOnly] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  /** Bumped after every completed release load; the coverage request depends on it (T9.9). */
  const [coverageGeneration, setCoverageGeneration] = useState(0);

  const { data: coverage, error: coverageError } = useApi<CoverageDTO | null>(
    (signal) =>
      !validId || season === null
        ? Promise.resolve(null)
        : fetchCoverage(seriesId, { season }, { signal }),
    [seriesId, validId, season, coverageGeneration],
  );

  useEffect(() => {
    if (data !== null) setSeries(data);
  }, [data]);

  const seasons = useMemo(() => {
    if (series === null) return [] as number[];
    return [...new Set(series.episodes.map((item) => item.season))].sort(
      (left, right) => left - right,
    );
  }, [series]);

  const seasonEpisodes = useMemo(() => {
    if (series === null || season === null) return [] as EpisodeDTO[];
    return series.episodes
      .filter((item) => item.season === season)
      .sort((left, right) => left.number - right.number);
  }, [series, season]);

  // Coverage for the selected season only; a previous season's payload is ignored until the new one
  // lands, and a failed request degrades every cell to a dash instead of blocking the screen.
  const coverageByEpisode = useMemo<ReadonlyMap<number, CoverageEpisodeDTO>>(() => {
    if (coverageError !== null || coverage === null || season === null) return new Map();
    if (coverage.season !== season) return new Map();
    return new Map<number, CoverageEpisodeDTO>(
      coverage.episodes.map((entry) => [entry.episode, entry]),
    );
  }, [coverage, coverageError, season]);

  /** Coverage is only trustworthy when it answered for the season currently on screen. */
  const coverageAvailable =
    coverageError === null && coverage !== null && season !== null && coverage.season === season;

  // The gap the header reports (T9.10): rows of the selected season with no stored release. Unknown
  // coverage keeps the subtitle at the plain count instead of inventing `NaN` or a fake zero.
  const missing = useMemo(() => {
    if (!coverageAvailable) return null;
    return seasonEpisodes.filter((item) => coverageByEpisode.get(item.number)?.releaseCount === 0)
      .length;
  }, [coverageAvailable, coverageByEpisode, seasonEpisodes]);

  // "Só sem lançamento" is a view over the same list — no extra request, no second source of truth.
  const visibleEpisodes = useMemo(() => {
    if (!pendingOnly) return seasonEpisodes;
    return seasonEpisodes.filter(
      (item) => !item.hasFile && (coverageByEpisode.get(item.number)?.releaseCount ?? 0) === 0,
    );
  }, [pendingOnly, seasonEpisodes, coverageByEpisode]);

  /** Before the season effect runs, the section still has to report the whole list's size. */
  const listedCount = season === null ? (series?.episodes.length ?? 0) : seasonEpisodes.length;

  const handleReleasesLoaded = useCallback((): void => {
    setCoverageGeneration((current) => current + 1);
  }, []);

  const handleSelectEpisode = useCallback((row: EpisodeDTO): void => {
    setSeason(row.season);
    setEpisode(row.number);
  }, []);

  const episodeColumns = useMemo(
    () => buildEpisodeColumns(coverageByEpisode, handleSelectEpisode),
    [coverageByEpisode, handleSelectEpisode],
  );

  // First render with a loaded series: select the first season and its first episode. Later, if
  // the current episode does not exist in the selected season, snap to that season's first one.
  useEffect(() => {
    if (series === null) return;
    if (season === null) {
      const firstSeason = seasons[0];
      if (firstSeason === undefined) return;
      setSeason(firstSeason);
      const firstEpisode = series.episodes
        .filter((item) => item.season === firstSeason)
        .sort((left, right) => left.number - right.number)[0];
      setEpisode(firstEpisode?.number ?? null);
      return;
    }
    if (episode === null || !seasonEpisodes.some((item) => item.number === episode)) {
      const firstEpisode = seasonEpisodes[0];
      if (firstEpisode !== undefined) setEpisode(firstEpisode.number);
    }
  }, [series, seasons, season, episode, seasonEpisodes]);

  const handleSeasonChange = useCallback(
    (value: string): void => {
      const nextSeason = Number(value);
      setSeason(nextSeason);
      const firstEpisode = series?.episodes
        .filter((item) => item.season === nextSeason)
        .sort((left, right) => left.number - right.number)[0];
      setEpisode(firstEpisode?.number ?? null);
    },
    [series],
  );

  const handleToggleMonitored = useCallback(
    (monitored: boolean): void => {
      if (series === null) return;
      const previous = series.monitored;
      setSeries({ ...series, monitored });

      void api.updateSeries(series.id, { monitored }).then(
        (updated) => {
          setSeries((current) => (current === null ? current : { ...current, ...updated }));
        },
        (reason: unknown) => {
          setSeries((current) =>
            current === null ? current : { ...current, monitored: previous },
          );
          toast.showToast({
            title: 'Não foi possível atualizar',
            description: toApiError(reason).message,
            tone: 'danger',
          });
        },
      );
    },
    [series, toast],
  );

  const handleDelete = useCallback((): void => {
    setDeleting(true);
    // `deleteFiles=false` is the contract default the spec asks for: removing the tracked series
    // must never silently unlink the user's files.
    void api.deleteSeries(seriesId, { deleteFiles: false }).then(
      () => {
        setDeleting(false);
        setDeleteOpen(false);
        toast.showToast({
          title: 'Série removida',
          description: series?.titleRomaji,
          tone: 'success',
        });
        navigate('/');
      },
      (reason: unknown) => {
        setDeleting(false);
        setDeleteOpen(false);
        toast.showToast({
          title: 'Não foi possível excluir',
          description: toApiError(reason).message,
          tone: 'danger',
        });
      },
    );
  }, [navigate, series, seriesId, toast]);

  if (!validId) {
    return (
      <EmptyState
        title="Série não encontrada"
        description="O identificador na URL não é válido."
        action={
          <Link className="app-link" to="/">
            Voltar para a biblioteca
          </Link>
        }
      />
    );
  }

  if (loading && series === null && error === null) {
    return (
      <div role="status" aria-label="Carregando série" style={{ display: 'grid', gap: 12 }}>
        <Skeleton width="60%" height={28} />
        <Skeleton width="100%" height={140} />
        <Skeleton width="100%" height={240} />
      </div>
    );
  }

  if (error !== null && series === null) {
    return (
      <Alert
        tone="danger"
        title="Não foi possível carregar a série"
        action={
          <Button variant="secondary" size="sm" onClick={reload}>
            Tentar novamente
          </Button>
        }
      >
        {error.message}
      </Alert>
    );
  }

  if (series === null) {
    return (
      <EmptyState
        title="Série não encontrada"
        description="Ela pode ter sido removida da biblioteca."
        action={
          <Link className="app-link" to="/">
            Voltar para a biblioteca
          </Link>
        }
      />
    );
  }

  const seasonOptions: DropdownOption[] = seasons.map((item) => ({
    value: String(item),
    label: `Temporada ${item}`,
  }));
  const episodeOptions: DropdownOption[] = seasonEpisodes.map((item) => ({
    value: String(item.number),
    label: `Episódio ${item.number}`,
  }));
  const synonyms = series.synonyms.filter((synonym) => synonym.trim() !== '');
  const relations = orderedRelations(series.relations);

  return (
    <section className="series-page" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Card padding="md">
        <div style={headerStyle}>
          {series.coverImage !== null ? (
            <img src={series.coverImage} alt="" style={coverStyle} />
          ) : (
            <div style={coverFallbackStyle} aria-hidden="true">
              {titleInitials(series.titleRomaji)}
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minWidth: 240 }}>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
              <Link className="app-link" to="/">
                ← Voltar para a biblioteca
              </Link>
              <Link className="app-link" to={`/series/${series.id}/scoring`}>
                Regras de pontuação
              </Link>
            </div>
            <h2 style={{ margin: 0, fontSize: 24 }}>{series.titleRomaji}</h2>
            {synonyms.length > 0 ? (
              <p style={{ margin: 0, color: 'var(--muted)', fontSize: 13 }}>
                Também conhecido como: {synonyms.join(' · ')}
              </p>
            ) : null}
            <p style={{ margin: 0, color: 'var(--muted)', fontSize: 13 }}>
              {titleMetaLabel(series)}
            </p>
            {relations.length > 0 ? (
              <ul aria-label="Sequências e predecessoras" style={relationListStyle}>
                {relations.map((relation) => {
                  const label = RELATION_LABELS[relation.relationType] ?? relation.relationType;
                  const title =
                    relation.titleRomaji.trim() !== ''
                      ? relation.titleRomaji
                      : (relation.titleEnglish ?? `AniList ${relation.anilistId}`);

                  return (
                    <li key={`${relation.relationType}:${relation.anilistId}`}>
                      <span>{label}: </span>
                      {relation.trackedSeriesId !== null ? (
                        <Link className="app-link" to={`/series/${relation.trackedSeriesId}`}>
                          {title}
                        </Link>
                      ) : (
                        <a
                          className="app-link"
                          href={`https://anilist.co/anime/${relation.anilistId}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {title}
                        </a>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>

          {/* Right-hand actions: the monitor switch and the destructive action hug their content
              instead of stretching across the header, so the label and its track read as one
              control (T9.14). `marginLeft: auto` keeps the block right-aligned when the header
              wraps under a narrow viewport. */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-end',
              gap: 10,
              marginLeft: 'auto',
            }}
          >
            <Switch
              size="sm"
              checked={series.monitored}
              onChange={handleToggleMonitored}
              label="Monitorado"
              ariaLabel={`Monitorar ${series.titleRomaji}`}
            />
            <Button variant="danger" onClick={() => setDeleteOpen(true)}>
              Excluir série
            </Button>
          </div>
        </div>
      </Card>

      <Section
        title="Episódios"
        subtitle={
          missing === null
            ? `${listedCount} episódios`
            : `${listedCount} episódios · ${missing} sem lançamento`
        }
        actions={
          <Switch
            size="sm"
            checked={pendingOnly}
            onChange={setPendingOnly}
            label="Só sem lançamento"
            ariaLabel="Só sem lançamento"
          />
        }
      >
        {series.episodes.length === 0 ? (
          <EmptyState
            title="Nenhum episódio cadastrado"
            description={
              <>
                O AniList não informou a contagem de episódios para esta série.
                <br />
                Busque um lançamento em <strong>Lançamentos</strong> para começar a lista de
                episódios.
              </>
            }
          />
        ) : pendingOnly && visibleEpisodes.length === 0 ? (
          <EmptyState title="Nenhum episódio pendente" />
        ) : (
          <DataTable
            ariaLabel="Episódios"
            columns={episodeColumns}
            rows={visibleEpisodes}
            rowKey={(item) =>
              item.id === null ? `synthetic:${item.season}:${item.number}` : String(item.id)
            }
            onRowClick={handleSelectEpisode}
          />
        )}
      </Section>

      {season !== null && episode !== null ? (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span style={{ color: 'var(--muted)', fontSize: 13 }}>Temporada</span>
            <Dropdown
              ariaLabel="Temporada"
              value={String(season)}
              options={seasonOptions}
              onChange={handleSeasonChange}
              size="md"
            />
            <span style={{ color: 'var(--muted)', fontSize: 13 }}>Episódio</span>
            <Dropdown
              ariaLabel="Episódio"
              value={String(episode)}
              options={episodeOptions}
              onChange={(value) => setEpisode(Number(value))}
              size="md"
            />
          </div>

          <ReleaseSection
            key={`${series.id}:${season}:${episode}`}
            seriesId={series.id}
            season={season}
            episode={episode}
            onLoaded={handleReleasesLoaded}
          />
        </>
      ) : null}

      <ConfirmModal
        open={deleteOpen}
        danger
        title="Excluir série"
        message={`Remover "${series.titleRomaji}" da biblioteca? Os arquivos em disco serão mantidos.`}
        confirmLabel={deleting ? 'Excluindo' : 'Excluir'}
        cancelLabel="Cancelar"
        onCancel={() => setDeleteOpen(false)}
        onConfirm={handleDelete}
      />
    </section>
  );
}
