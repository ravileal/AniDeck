import { useMemo, type ReactElement } from 'react';
import { useToast } from '@ravileal/ui';
import { useNavigate, useParams } from 'react-router-dom';
import { seriesWatchProgress } from '../api/series';
import { RemovalToast } from '../components/undo';
import { EpisodeDownloadModal } from './components/EpisodeDownloadModal';
import { EpisodeOptionsModal } from './components/EpisodeOptionsModal';
import { buildEpisodeColumns } from './series-screen/episodeColumns';
import { EpisodeTable } from './series-screen/EpisodeTable';
import { isFinishedAiring } from './series-screen/labels';
import { modalLabel, optionsLabel, rowKey } from './series-screen/rows';
import { SeriesHeader } from './series-screen/SeriesHeader';
import { SeriesPageFallback } from './series-screen/SeriesPageFallback';
import { seriesPageView } from './series-screen/seriesView';
import { useFileRemoval } from './series-screen/useFileRemoval';
import { useRowActions } from './series-screen/useRowActions';
import { useRowBusy } from './series-screen/useRowBusy';
import { useSeasonRefreshFor } from './series-screen/useSeasonRefresh';
import { useSeriesDetail } from './series-screen/useSeriesDetail';
import { useSeriesHeaderActions } from './series-screen/useSeriesHeaderActions';
import { useArmedDelete } from './useArmedDelete';

export {
  AIRING_STATUS_LABELS,
  RELATION_LABELS,
  downloadAllSummary,
  formatNextEpisodeAt,
  nextEpisodeLabel,
  orderedRelations,
} from './series-screen/labels';
// The airing helpers keep their old import path: the preview page and the television screen read
// `SeriesPage` for them, and a refactor must not move a public name.
export { isFinishedAiring } from './series-screen/labels';

/**
 * `/series/:id` — series detail and episode list (task T7.3).
 *
 * One tracked item is one season (T9.15): the page never offers a season selector. A series shows
 * the episodes of `series.season`; a film (`format === 'MOVIE'`) shows exactly one row and asks for
 * its release with no season/episode context, because the scorer must not treat it as a pack.
 *
 * The screen is a layout over the pieces under `series-screen/`: `useSeriesDetail` reads the season
 * and derives the rows, `useRowActions` / `useFileRemoval` own the row verbs, `SeriesHeader` and
 * `EpisodeTable` draw what they are handed, and `seriesPageView` decides which of the four
 * pre-series states is on screen. Each row owns its picker (T22.1, T26.3): the leading download
 * glyph opens the approved-release modal, the only thing on the page that reads `GET …/releases`,
 * so the screen fetches no release on mount.
 */
export function SeriesPage(): ReactElement {
  const toast = useToast();
  const navigate = useNavigate();
  const seriesId = Number(useParams<{ id: string }>().id ?? '');
  const validId = Number.isInteger(seriesId) && seriesId > 0;

  const detail = useSeriesDetail(seriesId, validId);
  const {
    setSeries,
    error,
    loading,
    reload,
    refresh,
    isMovie,
    seasonEpisodes,
    progressFor,
    transferFor,
  } = detail;
  const busy = useRowBusy();
  const arm = useArmedDelete({ keyOf: rowKey, disarmOnOutsidePress: true });
  const removal = useFileRemoval({
    series: detail.series,
    setSeries,
    reload,
    refresh,
    toast,
    disarm: arm.disarm,
    begin: busy.begin,
    end: busy.end,
  });
  const rows = useRowActions({
    series: detail.series,
    reload,
    toast,
    begin: busy.begin,
    end: busy.end,
  });
  const header = useSeriesHeaderActions({
    series: detail.series,
    setSeries,
    seriesId,
    navigate,
    toast,
  });

  // The read waits while the user owns the season: a row write is in flight, a file is being
  // removed, or a row picker is open; reading behind it would repaint the list under the gesture.
  useSeasonRefreshFor(detail, busy, rows);

  const episodeColumns = useMemo(
    () =>
      buildEpisodeColumns({
        onDetails: rows.openDownload,
        onGrab: rows.grabEpisode,
        onOptions: rows.openOptions,
        onMonitor: rows.monitorEpisode,
        onWatched: rows.watchedEpisode,
        onDeleteFile: removal.deleteFile,
        onArmDelete: arm.arm,
        onCancel: rows.cancelEpisode,
        onRetry: rows.retryEpisode,
        onRetryPrepare: rows.retryPrepare,
        onJumpQueue: rows.jumpEpisode,
        onRemoveFromQueue: rows.removeFromQueue,
        busyKey: busy.key,
        removingKey: removal.removingKey,
        removedKey: removal.notice.notice?.key ?? null,
        armedKey: arm.armedKey,
        progressFor,
        transferFor,
        movie: isMovie,
        finished: isFinishedAiring(detail.series?.airingStatus ?? null),
        seriesTitle: detail.series?.titleRomaji ?? '',
        episodes: seasonEpisodes,
      }),
    [
      rows.openDownload,
      rows.grabEpisode,
      rows.openOptions,
      rows.monitorEpisode,
      rows.watchedEpisode,
      removal.deleteFile,
      arm.arm,
      rows.cancelEpisode,
      rows.retryEpisode,
      rows.retryPrepare,
      rows.jumpEpisode,
      rows.removeFromQueue,
      busy.key,
      removal.removingKey,
      removal.notice.notice,
      arm.armedKey,
      progressFor,
      transferFor,
      isMovie,
      detail.series,
      seasonEpisodes,
    ],
  );

  const view = seriesPageView(validId, loading, error, detail.series);
  if (view.kind !== 'ready') return <SeriesPageFallback view={view} onRetry={reload} />;

  const series = view.series;
  // T45: a season with no watched episode prints no progress at all — the label only exists when
  // there is something to report.
  const watchedProgress = seriesWatchProgress(seasonEpisodes);

  return (
    <section className="series-page" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <SeriesHeader series={series} actions={header} />

      <EpisodeTable
        columns={episodeColumns}
        episodes={seasonEpisodes}
        watchedLabel={watchedProgress === null ? null : watchedProgress.label}
      />

      <EpisodeDownloadModal
        open={rows.downloadEpisode !== null}
        seriesId={series.id}
        episode={rows.downloadEpisode}
        label={modalLabel(isMovie)}
        transfer={
          rows.downloadEpisode === null
            ? null
            : (transferFor.get(rowKey(rows.downloadEpisode)) ?? null)
        }
        onClose={rows.closeDownload}
      />

      <EpisodeOptionsModal
        open={rows.optionsEpisode !== null}
        seriesId={series.id}
        season={isMovie ? undefined : series.season}
        episode={rows.optionsEpisode?.number}
        label={optionsLabel(rows.optionsEpisode, isMovie)}
        onClose={rows.closeOptions}
        onGrabbed={reload}
      />

      {/* The notice (T54, T85): it names what left and offers nothing. No "Desfazer" — the file is
        off the disk — and the sofa prints no such toast at all. */}
      <RemovalToast notice={removal.notice.notice} />
    </section>
  );
}
