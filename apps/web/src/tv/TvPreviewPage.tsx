import { useCallback, useMemo } from 'react';
import type { ReactElement } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { fetchAnimePreview } from '../api/series';
import type { AddMode } from '../api/series';
import type { AnimePreviewDTO } from '../api/types';
import { previewActions } from '../pages/components/anime-preview/actions';
import { useApi } from '../state/useApi';
import { useAddToLibrary } from '../pages/components/anime-preview/useAddToLibrary';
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
 *   same required choice — no automatic "monitor + sweep the backlog");
 * - adding lands on `/tv/series/:id` (the TV series screen), and "back" is always the shelf, never
 *   the browser's `history.back()` (a deep link does not have and which may lead anywhere);
 * - the focus ring is the usual one: OK activates the stop, Escape/461 climbs to the shelf.
 *
 * The stops themselves are `previewActions` (the desktop preview's own vocabulary); this screen only
 * paints them as a row of large buttons the ring can walk.
 */

/** What one stop of the preview does. `null` run means the action is painted disabled. */
interface PreviewStop {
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

/** The stop's spoken name: its label, and its sentence when it has one. */
const stopLabel = (stop: PreviewStop): string =>
  stop.description === '' ? stop.label : `${stop.label}: ${stop.description}`;

/** The blurred cover behind the screen; nothing at all when AniList has no image. */
function PreviewBackdrop({ cover }: { cover: string | null }): ReactElement | null {
  if (cover === null) return null;
  return (
    <div className="tv-preview-backdrop" aria-hidden="true">
      <img className="tv-preview-backdrop-image" src={cover} alt="" />
      <div className="tv-preview-scrim" />
    </div>
  );
}

/** The poster, or the two letters of the title when there is no cover to paint. */
function PreviewPoster({ cover, title }: { cover: string | null; title: string }): ReactElement {
  if (cover === null) {
    return (
      <div className="tv-preview-poster tv-preview-poster-fallback" aria-hidden="true">
        {title.slice(0, 2).toUpperCase()}
      </div>
    );
  }
  return <img className="tv-preview-poster" src={cover} alt="" data-tv-preview-cover />;
}

/** The three sentences the screen can owe the viewer while the read or the add is in flight. */
function PreviewNotices({
  loading,
  error,
  addError,
}: {
  loading: boolean;
  error: string | null;
  addError: string | null;
}): ReactElement {
  return (
    <>
      {loading ? (
        <p className="tv-preview-status" role="status">
          Carregando…
        </p>
      ) : null}
      {error === null ? null : (
        <p className="tv-preview-status" role="alert">
          Não foi possível carregar a prévia: {error}
        </p>
      )}
      {addError === null ? null : (
        <p className="tv-preview-status" role="alert">
          Não foi possível adicionar: {addError}
        </p>
      )}
    </>
  );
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

  const leave = useCallback((): void => {
    // A route, not `history.back()`: from a search, a deep link or the player the shelf is known.
    navigate('/tv');
  }, [navigate]);

  const { adding, addError, add } = useAddToLibrary(anilistId, (seriesId) => {
    // Stay inside `/tv/**`: the player and the season both start from the TV series screen.
    navigate(`/tv/series/${seriesId}`);
  });
  const startAdd = useCallback((mode: AddMode): void => add(mode), [add]);

  const openSeries = useCallback(
    (seriesId: number): void => navigate(`/tv/series/${seriesId}`),
    [navigate],
  );

  const stops = useMemo<PreviewStop[]>(
    () => previewActions(entry, { adding, onLeave: leave, onOpen: openSeries, onAdd: startAdd }),
    [adding, entry, leave, openSeries, startAdd],
  );

  const ring = useTvFocus({
    rows: [stops.length],
    columns: 1,
    /*
     * One row, declared as the column it is. Without the map the generic shelf walk treated ←/→ as
     * a ring — `→` on «Apenas adicionar» wrapped to «Voltar» — which is a horizontal walk in a
     * screen that has no horizontal neighbour: the ring floated through a vertical list. The map
     * says so in one line: ↑/↓ walk the buttons, ←/→ have nowhere to go and clamp.
     */
    map: [{ axis: 'vertical', count: stops.length }],
    onActivate: (focus) => {
      stops[focus.index]?.run?.();
    },
    onBack: leave,
  });

  const title = previewTitle(entry);
  const cover = entry?.coverImage ?? null;
  const meta = entry === null ? '' : previewMeta(entry);
  const description = entry?.description?.trim() ?? '';

  return (
    <section className="tv-preview" aria-label="Prévia do anime" data-tv-preview>
      <PreviewBackdrop cover={cover} />

      <div className="tv-preview-body">
        <PreviewPoster cover={cover} title={title} />

        <div className="tv-preview-info">
          <p className="tv-preview-eyebrow">
            AniList #{Number.isFinite(anilistId) ? anilistId : '—'}
          </p>
          <h1 className="tv-preview-title" data-tv-preview-title>
            {title}
          </h1>
          {meta === '' ? null : <p className="tv-preview-meta">{meta}</p>}
          {description === '' ? null : <p className="tv-preview-synopsis">{description}</p>}

          <PreviewNotices
            loading={preview.loading}
            error={preview.error === null ? null : preview.error.message}
            addError={addError === null ? null : addError.message}
          />

          <div className="tv-preview-actions" role="group" aria-label="Ações da prévia">
            {stops.map((stop, index) => (
              <button
                type="button"
                key={stop.key}
                className="tv-preview-action"
                data-tv-card
                data-action-id={stop.key}
                data-tone={stop.tone}
                data-focused={ring.isFocused(0, index) ? 'true' : 'false'}
                tabIndex={-1}
                ref={ring.registerCard(0, index)}
                onClick={() => {
                  ring.focusOn(0, index);
                  stop.run?.();
                }}
                aria-label={stopLabel(stop)}
                aria-disabled={stop.run === null ? 'true' : undefined}
              >
                <span className="tv-preview-action-label">
                  {adding && stop.key !== 'back' ? 'Adicionando…' : stop.label}
                </span>
                <span className="tv-preview-action-description">{stop.description}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
