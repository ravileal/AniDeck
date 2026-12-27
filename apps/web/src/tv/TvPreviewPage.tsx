import { useCallback, useMemo, useRef } from 'react';
import type { ReactElement } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { fetchAnimePreview } from '../api/series';
import type { AddMode } from '../api/series';
import type { AnimePreviewDTO } from '../api/types';
import { previewActions } from './preview-screen/previewActions';
import { useApi } from '../state/useApi';
import { useAddToLibrary } from '../shared/preview/useAddToLibrary';
import { useTvRefreshHandler } from './pullToRefresh';
import { usePreviewLeave } from './preview-screen/usePreviewLeave';
import { usePreviewSeams } from './preview-screen/usePreviewSeams';
import { useTvFocus } from './useTvFocus';
import {
  PreviewActions,
  PreviewBackPill,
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
 * - it speaks the same two add choices the desktop preview (T42) does («Baixar e acompanhar» and
 *   «Adicionar»), with the same labels and required choice — no automatic "monitor + sweep" default;
 * - adding lands on `/tv/series/:id` (the TV series screen), and leaving is the `Voltar` pill
 *   above the group (S64) running the same leave verb `usePreviewLeave` always ran — never the
 *   browser's `history.back()` (a deep link does not have and which may lead anywhere);
 * - the focus ring is the usual one: OK activates the stop, Escape/461 climbs to the shelf. The
 *   pill is its first card, but the ring still starts on the first action (`initial` below).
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
  const refreshPreview = preview.refresh;
  const refreshScreen = useCallback(async (): Promise<void> => {
    await refreshPreview();
  }, [refreshPreview]);
  useTvRefreshHandler(refreshScreen);

  const leave = usePreviewLeave();

  const { adding, addError, add } = useAddToLibrary(anilistId, (seriesId) => {
    // Stay inside TV routes: the player and the season both start from the TV series screen.
    navigate(`/series/${String(seriesId)}`);
  });
  const startAdd = useCallback((mode: AddMode): void => add(mode), [add]);

  const openSeries = useCallback(
    (seriesId: number): void => {
      void navigate(`/series/${seriesId}`);
    },
    [navigate],
  );

  const stops = useMemo<PreviewStop[]>(
    () => previewActions(entry, { adding, onOpen: openSeries, onAdd: startAdd }),
    [adding, entry, openSeries, startAdd],
  );

  /* S64: index 0 is the Voltar pill; the actions follow at 1..n, and the ring still starts on
   * the first action (`initial` is recomputed as the stops load — see useRingState). */
  const ring = useTvFocus({
    rows: [stops.length + 1],
    columns: 1,
    map: previewStopMap(stops.length + 1),
    initial: { row: 0, index: 1 },
    onActivate: (focus) => {
      (focus.index === 0 ? leave : stops[focus.index - 1]?.run)?.();
    },
    onBack: leave,
  });

  const sectionRef = useRef<HTMLElement | null>(null);
  usePreviewSeams(ring, stops.length, sectionRef);

  const title = previewTitle(entry);
  const cover = entry?.coverImage ?? null;
  // The blurred art behind everything is the entry's own banner when AniList has one,
  // and its poster otherwise (S61-A) — never a fixed asset, and nothing when neither exists.
  const backdropArt = entry?.bannerImage ?? cover;
  const meta = entry === null ? '' : previewMeta(entry);
  const description = entry?.description?.trim() ?? '';

  return (
    <section className="tv-preview" aria-label="Prévia do anime" data-tv-preview ref={sectionRef}>
      <PreviewBackdrop cover={backdropArt} />

      <PreviewBackPill ring={ring} onLeave={leave} />

      <div className="tv-preview-stack">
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

            <PreviewActions stops={stops} adding={adding} ring={ring} indexOffset={1} />
          </div>
        </div>
      </div>
    </section>
  );
}
