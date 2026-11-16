import { useCallback, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  ListCard,
  ListRow,
  Modal,
  PageHeader,
  Skeleton,
} from '@ravileal/ui';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toApiError } from '../api/client';
import type { ApiError } from '../api/client';
import { addAnimeToLibrary, fetchAnimePreview, fetchSeries, titleInitials } from '../api/series';
import type { AddMode } from '../api/series';
import type { AnimeMetadataDTO, SeriesDTO, SeriesRelationDTO } from '../api/types';
import { useApi } from '../state/useApi';
import { orderedRelations, RELATION_LABELS } from './SeriesPage';
import { addModeRows } from './components/AnimeSearchPanel';
import { ToneChip } from './components/SeriesModeModal';

/**
 * `/anilist/:anilistId` — the preview of one AniList entry the library does not track (task T9.16).
 *
 * The detail screen used to send an untracked relation to AniList's website; this screen keeps the
 * user inside the tracker: it shows the full entry, every relation is another internal target, and
 * the one action is "add to library" (`POST /api/v1/series`) or "open in library" once tracked.
 * There is deliberately no delete/exclude action here — removing a series stays on its own screen.
 *
 * `trackedSeriesId` from the endpoint answers the question for the entry itself; the library list
 * is fetched too so each relation edge knows whether it already has a local page. A failed library
 * read only degrades the edges to in-app previews, never blocks the screen.
 */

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

const synonymRowStyle = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 6,
} as const;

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

/** The same full-text rule as the series hero: no clamp, no word broken in the middle (T41). */
const synopsisStyle = {
  margin: 0,
  fontSize: 14,
  lineHeight: 1.55,
  maxWidth: '72ch',
  whiteSpace: 'pre-line',
  overflowWrap: 'break-word',
} as const;

/** `{year} · {format} · {episodesTotal} episódios`, with every unknown part left out. */
export const previewSubtitle = (entry: {
  year: number | null;
  format: string | null;
  episodesTotal: number | null;
}): string => {
  const episodes =
    entry.episodesTotal === null
      ? null
      : `${entry.episodesTotal} ${entry.episodesTotal === 1 ? 'episódio' : 'episódios'}`;
  const parts = [
    entry.year === null ? null : String(entry.year),
    entry.format === null || entry.format.trim() === '' ? null : entry.format,
    episodes,
  ].filter((part): part is string => part !== null);
  return parts.join(' · ');
};

export function AnimePreviewPage(): ReactElement {
  const navigate = useNavigate();
  const params = useParams<{ anilistId: string }>();
  const anilistId = Number(params.anilistId ?? '');
  const validId = Number.isInteger(anilistId) && anilistId > 0;

  const { data, error, loading, reload } = useApi(
    (signal) => (validId ? fetchAnimePreview(anilistId, { signal }) : Promise.resolve(null)),
    [anilistId, validId],
  );

  const { data: library } = useApi<SeriesDTO[]>(
    (signal) => (validId ? fetchSeries({ signal }) : Promise.resolve([])),
    [validId],
  );

  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<ApiError | null>(null);
  const [modeOpen, setModeOpen] = useState(false);

  const trackedByAnilistId = useMemo<ReadonlyMap<number, number>>(
    () => new Map<number, number>((library ?? []).map((item) => [item.anilistId, item.id])),
    [library],
  );

  // The preview's edges carry no local id of their own; the library read above supplies it without
  // a second api shape, matching how the detail screen decides between /series and /anilist.
  const relations = useMemo<SeriesRelationDTO[]>(() => {
    if (data === null) return [];
    return data.relations.map((relation) => ({
      relationType: relation.relationType,
      anilistId: relation.anilistId,
      titleRomaji: relation.titleRomaji,
      titleEnglish: relation.titleEnglish,
      format: relation.format,
      year: relation.year,
      coverImage: relation.coverImage,
      trackedSeriesId: trackedByAnilistId.get(relation.anilistId) ?? null,
    }));
  }, [data, trackedByAnilistId]);

  const visibleRelations = orderedRelations(relations);

  /**
   * T42 — the add is a decision, not a click: the button opens the three modes the search used to
   * offer inline, and only the picked row posts. The mode is always in the body, so the api never
   * falls back to its "monitor + sweep the whole backlog" default by accident.
   */
  const handleAdd = useCallback(
    (mode: AddMode): void => {
      if (adding) return;
      setModeOpen(false);
      setAdding(true);
      setAddError(null);
      void addAnimeToLibrary(anilistId, mode).then(
        (created) => {
          setAdding(false);
          navigate(`/series/${created.id}`);
        },
        (reason: unknown) => {
          setAdding(false);
          setAddError(toApiError(reason));
        },
      );
    },
    [adding, anilistId, navigate],
  );

  if (!validId) {
    return (
      <EmptyState
        title="Anime não encontrado"
        description="O identificador na URL não é válido."
        action={
          <Link className="app-link" to="/">
            Voltar para a biblioteca
          </Link>
        }
      />
    );
  }

  if (loading && data === null && error === null) {
    return (
      <div role="status" aria-label="Carregando anime" style={{ display: 'grid', gap: 12 }}>
        <Skeleton width="60%" height={28} />
        <Skeleton width="100%" height={180} />
      </div>
    );
  }

  if (error !== null && error.status === 404) {
    return (
      <EmptyState
        title="Anime não encontrado"
        description="O AniList não conhece este identificador."
        action={
          <Link className="app-link" to="/">
            Voltar para a biblioteca
          </Link>
        }
      />
    );
  }

  if (error !== null) {
    return (
      <Alert
        tone="danger"
        title="Não foi possível carregar o anime"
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

  if (data === null) {
    return (
      <EmptyState
        title="Anime não encontrado"
        description="O AniList não conhece este identificador."
        action={
          <Link className="app-link" to="/">
            Voltar para a biblioteca
          </Link>
        }
      />
    );
  }

  const synonyms = data.synonyms.filter((synonym) => synonym.trim() !== '');
  const synopsis = (data.description ?? '').trim();
  const subtitle = previewSubtitle(data);

  return (
    <section
      className="anime-preview-page"
      style={{ display: 'flex', flexDirection: 'column', gap: 16 }}
    >
      <PageHeader
        title={data.titleRomaji}
        {...(subtitle === '' ? {} : { subtitle })}
        onBack={() => navigate('/')}
        backLabel="Voltar para a biblioteca"
        actions={
          data.trackedSeriesId !== null ? (
            <Link className="app-link" to={`/series/${data.trackedSeriesId}`}>
              Abrir na biblioteca
            </Link>
          ) : (
            <Button onClick={() => setModeOpen(true)} disabled={adding}>
              {adding ? 'Adicionando…' : 'Adicionar à biblioteca'}
            </Button>
          )
        }
      />

      <AddModeDialog
        anime={modeOpen ? data : null}
        adding={adding}
        onClose={() => setModeOpen(false)}
        onPick={handleAdd}
      />

      {addError !== null ? (
        <Alert tone="danger" title="Não foi possível adicionar">
          {addError.message}
        </Alert>
      ) : null}

      <Card padding="md">
        <div style={headerStyle}>
          {data.coverImage !== null ? (
            <img src={data.coverImage} alt="" style={coverStyle} />
          ) : (
            <div style={coverFallbackStyle} aria-hidden="true">
              {titleInitials(data.titleRomaji)}
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minWidth: 240 }}>
            {data.titleNative !== null && data.titleNative.trim() !== '' ? (
              <p style={{ margin: 0, fontSize: 15 }}>{data.titleNative}</p>
            ) : null}
            {data.titleEnglish !== null && data.titleEnglish.trim() !== '' ? (
              <p style={{ margin: 0, color: 'var(--muted)', fontSize: 14 }}>{data.titleEnglish}</p>
            ) : null}

            {synonyms.length > 0 ? (
              <div style={synonymRowStyle} aria-label="Sinônimos">
                {synonyms.map((synonym) => (
                  <Badge key={synonym} tone="neutral" variant="soft">
                    {synonym}
                  </Badge>
                ))}
              </div>
            ) : null}

            {synopsis !== '' ? (
              <p data-testid="preview-synopsis" style={synopsisStyle}>
                {synopsis}
              </p>
            ) : null}

            {visibleRelations.length > 0 ? (
              <ul aria-label="Sequências e predecessoras" style={relationListStyle}>
                {visibleRelations.map((relation) => {
                  const label = RELATION_LABELS[relation.relationType] ?? relation.relationType;
                  const title =
                    relation.titleRomaji.trim() !== ''
                      ? relation.titleRomaji
                      : (relation.titleEnglish ?? `AniList ${relation.anilistId}`);

                  return (
                    <li key={`${relation.relationType}:${relation.anilistId}`}>
                      <span>{label}: </span>
                      <Link
                        className="app-link"
                        to={
                          relation.trackedSeriesId !== null
                            ? `/series/${relation.trackedSeriesId}`
                            : `/anilist/${relation.anilistId}`
                        }
                      >
                        {title}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        </div>
      </Card>
    </section>
  );
}

/**
 * The preview's mode selector (T42) — the exact rows the search used to show behind its cover `+`.
 *
 * It lives on this page because "add to the library" is a decision with consequences (`all` sweeps
 * the backlog, `future` follows, `none` only bookmarks), and the screen that shows the entry is the
 * only one where the user can read what they are about to add.
 */
function AddModeDialog({
  anime,
  adding,
  onClose,
  onPick,
}: {
  anime: AnimeMetadataDTO | null;
  adding: boolean;
  onClose: () => void;
  onPick: (mode: AddMode) => void;
}): ReactElement {
  const rows = anime === null ? [] : addModeRows(anime);

  return (
    <Modal
      open={anime !== null}
      title={anime === null ? '' : `Adicionar ${anime.titleRomaji}`}
      onClose={onClose}
    >
      <ListCard>
        {rows.map((row, index) => (
          <ListRow
            key={row.mode}
            borderBottom={index < rows.length - 1}
            ariaLabel={row.label}
            onClick={() => {
              if (!adding) onPick(row.mode);
            }}
          >
            <ToneChip tone={row.tone}>{row.icon}</ToneChip>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontWeight: 600 }}>{row.label}</span>
              <span style={{ fontSize: 12, color: 'var(--muted)' }}>{row.description}</span>
            </div>
          </ListRow>
        ))}
      </ListCard>
    </Modal>
  );
}
