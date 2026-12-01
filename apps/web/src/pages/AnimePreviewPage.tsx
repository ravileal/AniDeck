import { useCallback, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { Alert, Button, PageHeader } from '@ravileal/ui';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { fetchAnimePreview, fetchSeries } from '../api/series';
import type { AddMode } from '../api/series';
import type { AnimeRelationDTO, SeriesDTO, SeriesRelationDTO } from '../api/types';
import { useApi } from '../state/useApi';
import { orderedRelations } from './SeriesPage';
import { AddModeDialog } from './components/anime-preview/AddModeDialog';
import { EntryDetails } from './components/anime-preview/EntryDetails';
import {
  PreviewLoadError,
  PreviewNotFound,
  PreviewSkeleton,
} from './components/anime-preview/PreviewFallbacks';
import { useAddToLibrary } from './components/anime-preview/useAddToLibrary';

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
 *
 * The paint lives in `components/anime-preview/`: this page owns the two reads, the add and the
 * four states that are not a ficha (bad URL, unknown entry, failed read, read in flight).
 */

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

/** The relations this entry has, each carrying the local id the library read supplied. */
const relationsOf = (
  data: { relations: readonly AnimeRelationDTO[] } | null,
  tracked: ReadonlyMap<number, number>,
): SeriesRelationDTO[] => {
  if (data === null) return [];
  return data.relations.map((relation) => ({
    relationType: relation.relationType,
    anilistId: relation.anilistId,
    titleRomaji: relation.titleRomaji,
    titleEnglish: relation.titleEnglish,
    format: relation.format,
    year: relation.year,
    coverImage: relation.coverImage,
    trackedSeriesId: tracked.get(relation.anilistId) ?? null,
  }));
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

  const [modeOpen, setModeOpen] = useState(false);
  const { adding, addError, add } = useAddToLibrary(anilistId, (seriesId) =>
    navigate(`/series/${seriesId}`),
  );

  const trackedByAnilistId = useMemo<ReadonlyMap<number, number>>(
    () => new Map<number, number>((library ?? []).map((item) => [item.anilistId, item.id])),
    [library],
  );

  // The preview's edges carry no local id of their own; the library read above supplies it without
  // a second api shape, matching how the detail screen decides between /series and /anilist.
  const relations = useMemo<SeriesRelationDTO[]>(
    () => relationsOf(data, trackedByAnilistId),
    [data, trackedByAnilistId],
  );
  const visibleRelations = orderedRelations(relations);

  /**
   * T42 — the add is a decision, not a click: the button opens the three modes the search used to
   * offer inline, and only the picked row posts. The dialog closes first, so the write is never
   * made under an open list.
   */
  const handleAdd = useCallback(
    (mode: AddMode): void => {
      setModeOpen(false);
      add(mode);
    },
    [add],
  );

  if (!validId) return <PreviewNotFound description="O identificador na URL não é válido." />;
  if (loading && data === null && error === null) return <PreviewSkeleton />;
  if (error !== null && error.status === 404) {
    return <PreviewNotFound description="O AniList não conhece este identificador." />;
  }
  if (error !== null) return <PreviewLoadError error={error} onRetry={reload} />;
  if (data === null) {
    return <PreviewNotFound description="O AniList não conhece este identificador." />;
  }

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
        actions={headerActions({
          trackedSeriesId: data.trackedSeriesId,
          adding,
          onAdd: () => setModeOpen(true),
        })}
      />

      <AddModeDialog
        anime={modeOpen ? data : null}
        adding={adding}
        onClose={() => setModeOpen(false)}
        onPick={handleAdd}
      />

      {addError === null ? null : (
        <Alert tone="danger" title="Não foi possível adicionar">
          {addError.message}
        </Alert>
      )}

      <EntryDetails entry={data} relations={visibleRelations} />
    </section>
  );
}

/** The header's one action: open the tracked series, or the add button while nothing is added. */
function headerActions({
  trackedSeriesId,
  adding,
  onAdd,
}: {
  trackedSeriesId: number | null;
  adding: boolean;
  onAdd: () => void;
}): ReactElement {
  if (trackedSeriesId !== null) {
    return (
      <Link className="app-link" to={`/series/${trackedSeriesId}`}>
        Abrir na biblioteca
      </Link>
    );
  }
  return (
    <Button onClick={onAdd} disabled={adding}>
      {adding ? 'Adicionando…' : 'Adicionar à biblioteca'}
    </Button>
  );
}
