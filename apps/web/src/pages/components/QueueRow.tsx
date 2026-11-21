import { useState } from 'react';
import type { CSSProperties, ReactElement } from 'react';
import { Badge, Button, Card, IconButton, ProgressBar, Tooltip } from '@ravileal/ui';
import {
  canCancel,
  canDeleteQueueFiles,
  canPauseQueueItem,
  canResumeQueueItem,
  canRetry,
  queueEpisodesLabel,
  queueIndexerLabel,
  queueRowStateLabel,
  queueRowStateTone,
  queueStateLabel,
  queueTimelineTime,
  queueTranslationLabel,
  queueTranslationTitle,
  torrentFileName,
} from '../../api/queue';
import { progressLabel } from '../../api/queueStream';
import { queueSwapReasonLabel, queueSwapTitle } from '../../api/queueSwap';
import { formatBytes } from '../../api/releases';
import type { ImportMode, QueueItemDTO, TorrentProgressDTO } from '../../api/types';
import { HistoryIcon, InfoIcon, LinkIcon, RefreshIcon, StopIcon, TrashIcon } from './icons';
import { PlaybackButton } from './PlaybackButton';
import { TorrentHistoryModal } from './TorrentHistoryModal';

/**
 * One queue row (task T7.3, context in T9.12, live numbers in T24.1, read as one download in T26.2).
 *
 * The row reads top-down as the lifecycle of a single file, left to right as "what / which / how
 * much / what can I do":
 *
 * 1. state, infohash (left, quiet, truncated), the episode in emphasis, then the series title;
 *    the size is the placed file's own size, the retry count only exists after a retry, and the
 *    actions live on the far right as icon-only buttons;
 * 2. the release provenance — indexer, verbatim release title (the link to the torrent page when
 *    one exists), no separate link text;
 * 3. the names of the files the importer actually saved, one per line, each with its own size;
 * 4. the states the item walked, each with its local time, plus the subtitle verdict when the
 *    pipeline reported one — a state with no transition is absent rather than printed with a
 *    placeholder. `lastError` closes the row as before.
 *
 * A row whose torrent the client is carrying (`published`, or the legacy `downloading`) shows the
 * live sample of its torrent, joined by infohash: a bar plus one line of numbers, painted `warning`
 * when the sample is old or the upstream is not live. With no sample yet it shows an indeterminate
 * bar and `aguardando amostra`, so "no data" never looks like "0 %". Every other state renders
 * no bar and no placeholder.
 *
 * Retry and Cancel are rendered only while the state allows them: a disabled button on a settled
 * row is a button the user keeps pressing. Arquivos stays (disabled) because the file list is
 * information, not an action, and it disappears when the page does not pass `onFiles`. The
 * predicates come from `api/queue.ts`, the same ones the page uses.
 *
 * T43 adds the two controls the queue was missing: an in-flight row carries **Pausar** (or
 * **Retomar**, when `pausedAt` is set) beside Cancelar, and a settled row carries **Apagar
 * arquivos** — the payload cleanup the api always had and no screen called. Each of them exists
 * only while the page passes the handler, so a screen (or a test) that does not offer the action
 * renders exactly what it did before; `IMPORT_MODE=hardlink` removes the cleanup, and a row the
 * api answered `player_side_download` for never draws Pausar. The state badge says "Pausado" for a
 * paused row: pausing is not a new state, but it is what the screen must tell.
 *
 * `▶ Assistir` (T36) leads that group whenever the row names a torrent, and only after the api
 * confirmed the player serves it — the button owns that read, so this row never waits for it and
 * never breaks when the player is off on the stack.
 *
 * A swapped chain stays readable (T28.4): the row always tells what is downloading *now*, and when
 * the tracker dropped a previous torrent it adds a quiet reason chip plus the history button. Both
 * only exist while `swap.count > 0` — a row that never swapped gets no empty past. The history is a
 * modal owned by the row, so the chip and the button live beside the torrent they describe.
 */

export interface QueueRowProps {
  item: QueueItemDTO;
  busy?: boolean;
  onRetry: (item: QueueItemDTO) => void;
  onCancel: (item: QueueItemDTO) => void;
  /** Opens the pack-file modal; the button is absent when the page does not pass it (T9.20). */
  onFiles?: (item: QueueItemDTO) => void;
  /** `POST :id/pause` (T43); the action is absent when the page does not pass it. */
  onPause?: (item: QueueItemDTO) => void;
  /** `POST :id/resume` (T43); shown instead of pause while the row carries `pausedAt`. */
  onResume?: (item: QueueItemDTO) => void;
  /** `DELETE :id/file` (T43); absent when the page does not offer the payload cleanup. */
  onDeleteFiles?: (item: QueueItemDTO) => void;
  /** `IMPORT_MODE` from `GET /config`; `hardlink` hides the payload cleanup (T43). */
  importMode?: ImportMode;
  /**
   * The api answered `player_side_download` for this row (T43): the player's own client is
   * downloading it, so pausing Transmission would pause nothing. The pause button is hidden.
   */
  playerSide?: boolean;
  /** Live sample of this row's torrent, joined on `item.source.infoHash` (T24.1). */
  progress?: TorrentProgressDTO;
  /** Whether the page judged that sample stale or the upstream not live; paints the bar warning. */
  progressStale?: boolean;
}

const metaStyle: CSSProperties = { color: 'var(--ui-text-3)', fontSize: 12 };

const titleLinkStyle: CSSProperties = { fontWeight: 600 };

const lineStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 10,
};

const releaseTitleStyle: CSSProperties = {
  ...metaStyle,
  flex: '1 1 240px',
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

/** Same slot as the plain title, but a flex box so the link glyph keeps its own width. */
const releaseLinkStyle: CSSProperties = {
  ...metaStyle,
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  flex: '1 1 240px',
  minWidth: 0,
};

const releaseTitleTextStyle: CSSProperties = {
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

const fileLineStyle: CSSProperties = {
  ...metaStyle,
  display: 'flex',
  alignItems: 'baseline',
  gap: 8,
};

const fileNameStyle: CSSProperties = {
  fontFamily: 'monospace',
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

const hashStyle: CSSProperties = {
  ...metaStyle,
  fontFamily: 'monospace',
};

const errorStyle: CSSProperties = {
  color: 'var(--ui-red)',
  fontSize: 12,
  overflowWrap: 'anywhere',
};

const actionGroupStyle: CSSProperties = { display: 'flex', gap: 6, marginLeft: 'auto' };

/**
 * Whether the row's torrent is in the download client right now. The api hands the item to the hub
 * and marks it `published` — nothing in the queue ever writes the separate `downloading` state — so
 * gating the bar on `downloading` alone leaves the screen mute for every real download.
 */
const isInFlight = (state: QueueItemDTO['state']): boolean =>
  state === 'published' || state === 'downloading';

export function QueueRow({
  item,
  busy = false,
  onRetry,
  onCancel,
  onFiles,
  onPause,
  onResume,
  onDeleteFiles,
  importMode,
  playerSide = false,
  progress,
  progressStale = false,
}: QueueRowProps): ReactElement {
  const retryable = canRetry(item.state);
  const cancellable = canCancel(item.state);
  /*
   * T43: the two halves of the same operation. A player-side download never offers pause — the api
   * would refuse it — and the payload cleanup belongs to a settled row only.
   */
  const pausable = onPause !== undefined && !playerSide && canPauseQueueItem(item);
  const resumable = onResume !== undefined && canResumeQueueItem(item);
  const deletable =
    onDeleteFiles !== undefined && canDeleteQueueFiles(item, importMode) && !playerSide;
  const [historyOpen, setHistoryOpen] = useState(false);

  /*
   * `swap` is optional on the mirror so an api deployed before the field leaves the row quiet. The
   * count is the only gate for the chip and the button: no swap, no history.
   */
  const swap = item.swap ?? null;
  const swapCount = swap?.count ?? 0;
  const swapped = swapCount > 0;

  /*
   * The api lane ships `files` last, so a row can be answered without the field at runtime. An
   * older api must leave the row quiet, never throw: the queue is the screen the user watches
   * while a download runs, and it cannot go blank because one field arrived `undefined`.
   */
  const files = item.files ?? [];

  /*
   * The row names a torrent *and* has video behind it: the client is carrying it (`published`, or
   * the legacy `downloading`), the importer is placing it, or it already placed the file (T36). A
   * `queued` row has an infohash but no file yet, so it asks nothing. Whether the player actually
   * serves the row is the api's answer — the button reads it and stays absent when the stack has no
   * player (`503 player_disabled`) or the read fails.
   */
  const playable =
    item.source?.infoHash != null &&
    (isInFlight(item.state) || item.state === 'importing' || item.state === 'imported');

  /*
   * A file's size is what the importer placed, so the row adds up what it saved instead of
   * repeating the torrent total. Before that, `source.size` is the only number there is, and it is
   * labelled `(pacote)` so a pack total never reads as one episode's file.
   */
  const size =
    files.length > 0 ? files.reduce((sum, file) => sum + file.size, 0) : (item.source?.size ?? 0);

  return (
    <Card padding="sm" className={item.state === 'swapped' ? 'queue-row--swapped' : undefined}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={lineStyle}>
          <Badge tone={queueRowStateTone(item)} variant="soft" dot>
            {queueRowStateLabel(item)}
          </Badge>
          {swapped && swap !== null ? (
            <Tooltip delay={0} content={queueSwapTitle(swap.reason, swap.at)}>
              <Badge tone="warning" variant="soft">
                {queueSwapReasonLabel(swap.reason)}
              </Badge>
            </Tooltip>
          ) : null}
          {item.source !== null && item.source.infoHash !== null ? (
            <span style={hashStyle} title={item.source.infoHash}>
              {item.source.infoHash.slice(0, 12)}
            </span>
          ) : null}
          <Badge tone="accent" variant="soft" style={{ fontWeight: 600 }}>
            {queueEpisodesLabel(item.season, item.episodes)}
          </Badge>
          <a className="app-link" href={`/series/${item.series.id}`} style={titleLinkStyle}>
            {item.series.title}
          </a>
          {item.source !== null ? (
            <span style={metaStyle}>
              {files.length > 0 ? formatBytes(size) : `${formatBytes(size)} (pacote)`}
            </span>
          ) : null}
          {item.attempts > 1 ? (
            <span style={metaStyle}>Retentativas: {item.attempts - 1}</span>
          ) : null}
          <span style={{ ...metaStyle, fontFamily: 'monospace' }}>{item.id.slice(0, 8)}</span>

          <div style={actionGroupStyle}>
            {playable ? (
              <PlaybackButton
                kind="queue"
                id={item.id}
                title={`${item.series.title} ${queueEpisodesLabel(item.season, item.episodes)}`}
                code={queueEpisodesLabel(item.season, item.episodes)}
                disabled={busy}
              />
            ) : null}
            {swapped ? (
              <IconButton
                size="sm"
                variant="ghost"
                aria-label="Histórico de torrents"
                title="Histórico de torrents"
                onClick={() => setHistoryOpen(true)}
              >
                <HistoryIcon />
              </IconButton>
            ) : null}
            {retryable ? (
              <IconButton
                size="sm"
                variant="ghost"
                aria-label="Tentar novamente"
                title="Tentar novamente"
                disabled={busy}
                onClick={() => onRetry(item)}
              >
                <RefreshIcon />
              </IconButton>
            ) : null}
            {onFiles !== undefined ? (
              <IconButton
                size="sm"
                variant="ghost"
                aria-label="Arquivos"
                title="Arquivos"
                disabled={busy || item.source?.infoHash == null}
                onClick={() => onFiles(item)}
              >
                <InfoIcon />
              </IconButton>
            ) : null}
            {pausable ? (
              <Button
                size="sm"
                variant="secondary"
                title="Pausar o download"
                disabled={busy}
                onClick={() => onPause?.(item)}
              >
                Pausar
              </Button>
            ) : null}
            {resumable ? (
              <Button
                size="sm"
                variant="secondary"
                title="Retomar o download"
                disabled={busy}
                onClick={() => onResume?.(item)}
              >
                Retomar
              </Button>
            ) : null}
            {cancellable ? (
              <IconButton
                size="sm"
                variant="ghost"
                aria-label="Cancelar"
                title="Cancelar"
                style={{ color: 'var(--ui-red)' }}
                disabled={busy}
                onClick={() => onCancel(item)}
              >
                <StopIcon />
              </IconButton>
            ) : null}
            {deletable ? (
              <IconButton
                size="sm"
                variant="ghost"
                aria-label="Apagar arquivos"
                title="Apagar os arquivos baixados"
                disabled={busy}
                onClick={() => onDeleteFiles?.(item)}
              >
                <TrashIcon />
              </IconButton>
            ) : null}
          </div>
        </div>

        {isInFlight(item.state) ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <ProgressBar
              value={progress === undefined ? undefined : progress.percent}
              max={100}
              size="sm"
              tone={progressStale ? 'warning' : 'accent'}
              label="Progresso do download"
            />
            <span style={metaStyle}>
              {progress === undefined ? 'aguardando amostra' : progressLabel(progress)}
            </span>
          </div>
        ) : null}

        {item.source !== null ? (
          <div style={lineStyle}>
            <Badge tone="neutral" variant="outline">
              {queueIndexerLabel(item.source.indexer)}
            </Badge>
            {item.source.pageUrl !== null ? (
              <a
                className="app-link"
                href={item.source.pageUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={item.source.title}
                style={releaseLinkStyle}
              >
                <span style={releaseTitleTextStyle}>{item.source.title}</span>
                <LinkIcon />
              </a>
            ) : (
              <span style={releaseTitleStyle} title={item.source.title}>
                {item.source.title}
              </span>
            )}
          </div>
        ) : null}

        {files.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            {files.map((file) => (
              <span key={`${file.episode}-${file.path}`} style={fileLineStyle} title={file.path}>
                {/*
                 * Documented as a basename; running it through the helper the pack modal already
                 * uses also keeps an api that ships the whole library path readable here.
                 */}
                <span style={fileNameStyle}>{torrentFileName(file.name)}</span>
                <span>{formatBytes(file.size)}</span>
              </span>
            ))}
          </div>
        ) : null}

        {item.timeline.length > 0 || item.translation !== null ? (
          <div style={{ ...lineStyle, gap: 10 }}>
            {item.timeline.length > 0 ? (
              <div aria-label="Linha do tempo" style={{ ...lineStyle, gap: 10 }}>
                {item.timeline.map((entry) => (
                  <span key={`${entry.state}-${entry.at}`} style={metaStyle} title={entry.at}>
                    {queueStateLabel(entry.state)} {queueTimelineTime(entry.at)}
                  </span>
                ))}
              </div>
            ) : null}

            {item.translation !== null ? (
              <span style={metaStyle} title={queueTranslationTitle(item.translation)}>
                {queueTranslationLabel(item.translation)}
              </span>
            ) : null}
          </div>
        ) : null}

        {/*
         * T71: the player's refusal lives on `prepareError` — the download row itself never failed,
         * so `lastError` says nothing about it. Both are printed the same way: the queue's reason
         * is the only error sentence this screen ever shows for a waiting row.
         */}
        {(item.prepareError ?? item.lastError) !== null &&
        (item.prepareError ?? item.lastError) !== '' ? (
          <span style={errorStyle}>{item.prepareError ?? item.lastError}</span>
        ) : null}
      </div>

      {historyOpen && swapped ? (
        <TorrentHistoryModal
          target={{
            queueItemId: item.id,
            seriesTitle: item.series.title,
            season: item.season,
            episodes: item.episodes,
          }}
          onClose={() => setHistoryOpen(false)}
        />
      ) : null}
    </Card>
  );
}
