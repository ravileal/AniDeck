import { useCallback, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { toApiError } from '../api/client';
import { addAnimeToLibrary, fetchAnimePreview } from '../api/series';
import type { AddMode } from '../api/series';
import type { AnimePreviewDTO } from '../api/types';
import { addModeRows } from '../pages/components/AnimeSearchPanel';
import { useApi } from '../state/useApi';
import { useTvFocus } from './useTvFocus';

/**
 * `/tv/anilist/:anilistId` — the AniList preview, as a television screen (T46 §3).
 *
 * The shelf's search used to send OK to the desktop `/anilist/:id`. The `?tv=1` query kept the
 * header out, but the page itself was the browser layout, and its back link went to the desktop
 * library: the viewer fell out of the 10-foot mode mid-flow without ever asking to. The TV preview
 * is a route of its own, under `/tv/**`:
 *
 * - it speaks the same three add modes the desktop preview (T42) does, with the same labels and the
 *   same required choice — no automatic "monitor + sweep the backlog";
 * - adding lands on `/tv/series/:id` (the TV series screen), and "back" is always the shelf, never
 *   the browser's `history.back()` (which a deep link does not have and which may lead anywhere);
 * - the focus ring is the usual one: OK activates the stop, Escape/461 climbs to the shelf.
 *
 * The page reads no new endpoint: `GET /api/v1/metadata/anilist/:id` already answers the ficha, the
 * relation edges and the local `trackedSeriesId`, and `POST /api/v1/series` already takes the mode.
 */

/** What one stop of the preview does. `null` run means the action is painted disabled. */
interface PreviewAction {
  key: string;
  label: string;
  description: string;
  run: (() => void) | null;
  tone: 'neutral' | 'accent' | 'info' | 'danger';
}

/** `2018 · TV · 13 episódios`, with every unknown part left out. */
export function previewMeta(entry: {
  year: number | null;
  format: string | null;
  episodesTotal: number | null;
}): string {
  const episodes =
    entry.episodesTotal === null
      ? null
      : `${entry.episodesTotal} ${entry.episodesTotal === 1 ? 'episódio' : 'episódios'}`;
  return [entry.year === null ? null : String(entry.year), entry.format, episodes]
    .filter((part): part is string => part !== null && part.trim() !== '')
    .join(' · ');
}

/** The title the screen leads with: romaji, then English, then native. */
export function previewTitle(entry: AnimePreviewDTO | null): string {
  if (entry === null) return 'Anime';
  for (const title of [entry.titleRomaji, entry.titleEnglish, entry.titleNative]) {
    if (typeof title === 'string' && title.trim() !== '') return title.trim();
  }
  return 'Anime';
}

export function TvPreviewPage(): ReactElement {
  const { anilistId: rawId } = useParams<{ anilistId: string }>();
  const anilistId = Number(rawId ?? '');
  const validId = Number.isInteger(anilistId) && anilistId > 0;
  const navigate = useNavigate();

  const preview = useApi<AnimePreviewDTO | null>(
    (signal) => (validId ? fetchAnimePreview(anilistId, { signal }) : Promise.resolve(null)),
    [anilistId, validId],
  );
  const entry = preview.data;

  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const leave = useCallback((): void => {
    // A route, not `history.back()`: from a search, a deep link or the player the shelf is known.
    navigate('/tv');
  }, [navigate]);

  const add = useCallback(
    (mode: AddMode): void => {
      if (adding || !validId) return;
      setAdding(true);
      setAddError(null);
      void addAnimeToLibrary(anilistId, mode).then(
        (created) => {
          setAdding(false);
          // Stay inside `/tv/**`: the player and the season both start from the TV series screen.
          navigate(`/tv/series/${created.id}`);
        },
        (reason: unknown) => {
          setAdding(false);
          setAddError(toApiError(reason).message);
        },
      );
    },
    [adding, anilistId, navigate, validId],
  );

  const actions = useMemo<PreviewAction[]>(() => {
    const back: PreviewAction = {
      key: 'back',
      label: 'Voltar para a estante',
      description: 'sai desta prévia sem adicionar nada',
      run: leave,
      tone: 'neutral',
    };
    if (entry === null) return [back];

    if (entry.trackedSeriesId !== null) {
      return [
        back,
        {
          key: 'open',
          label: 'Abrir na biblioteca',
          description: 'esta série já está na biblioteca',
          run: () => navigate(`/tv/series/${entry.trackedSeriesId}`),
          tone: 'accent',
        },
      ];
    }

    return [
      back,
      ...addModeRows(entry).map((row) => ({
        key: row.mode,
        label: row.label,
        description: row.description,
        run: adding ? null : () => add(row.mode),
        tone: row.tone,
      })),
    ];
  }, [add, adding, entry, leave, navigate]);

  const ring = useTvFocus({
    rows: [actions.length],
    columns: 1,
    onActivate: (focus) => {
      actions[focus.index]?.run?.();
    },
    onBack: leave,
  });

  const title = previewTitle(entry);
  const cover = entry?.coverImage ?? null;
  const meta = entry === null ? '' : previewMeta(entry);
  const description = entry?.description?.trim() ?? '';

  return (
    <section className="tv-preview" aria-label="Prévia do anime" data-tv-preview>
      {cover === null ? null : (
        <div className="tv-preview-backdrop" aria-hidden="true">
          <img className="tv-preview-backdrop-image" src={cover} alt="" />
          <div className="tv-preview-scrim" />
        </div>
      )}

      <div className="tv-preview-body">
        {cover === null ? (
          <div className="tv-preview-poster tv-preview-poster-fallback" aria-hidden="true">
            {title.slice(0, 2).toUpperCase()}
          </div>
        ) : (
          <img className="tv-preview-poster" src={cover} alt="" data-tv-preview-cover />
        )}

        <div className="tv-preview-info">
          <p className="tv-preview-eyebrow">
            AniList #{Number.isFinite(anilistId) ? anilistId : '—'}
          </p>
          <h1 className="tv-preview-title" data-tv-preview-title>
            {title}
          </h1>
          {meta === '' ? null : <p className="tv-preview-meta">{meta}</p>}
          {description === '' ? null : <p className="tv-preview-synopsis">{description}</p>}

          {preview.loading ? (
            <p className="tv-preview-status" role="status">
              Carregando…
            </p>
          ) : null}
          {preview.error === null ? null : (
            <p className="tv-preview-status" role="alert">
              Não foi possível carregar a prévia: {preview.error.message}
            </p>
          )}
          {addError === null ? null : (
            <p className="tv-preview-status" role="alert">
              Não foi possível adicionar: {addError}
            </p>
          )}

          <div className="tv-preview-actions" role="group" aria-label="Ações da prévia">
            {actions.map((action, index) => (
              <button
                type="button"
                key={action.key}
                className="tv-preview-action"
                data-tv-card
                data-action-id={action.key}
                data-tone={action.tone}
                data-focused={ring.isFocused(0, index) ? 'true' : 'false'}
                tabIndex={-1}
                ref={ring.registerCard(0, index)}
                onClick={() => {
                  ring.focusOn(0, index);
                  action.run?.();
                }}
                aria-label={
                  action.description === ''
                    ? action.label
                    : `${action.label}: ${action.description}`
                }
                aria-disabled={action.run === null ? 'true' : undefined}
              >
                <span className="tv-preview-action-label">
                  {adding && action.key !== 'back' ? 'Adicionando…' : action.label}
                </span>
                <span className="tv-preview-action-description">{action.description}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
