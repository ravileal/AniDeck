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
import {
  PreviewActions,
  PreviewBackdrop,
  PreviewNotices,
  PreviewPoster,
  previewMeta,
  previewStopMap,
  previewTitle,
} from './preview-screen/previewParts';
import type { PreviewStop } from './preview-screen/previewParts';

export { previewMeta, previewTitle } from './preview-screen/previewParts';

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
 * composes them. Everything it paints — the backdrop, the poster, the notices, the buttons and the
 * words they carry — lives in `preview-screen/previewParts`.
 */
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
    map: previewStopMap(stops.length),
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

          <PreviewActions stops={stops} adding={adding} ring={ring} />
        </div>
      </div>
    </section>
  );
}
