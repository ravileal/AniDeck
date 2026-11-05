import type { CSSProperties, ReactElement } from 'react';
import { Badge, Button, Card, ProgressBar } from '@ravileal/ui';
import {
  canCancel,
  canRetry,
  queueEpisodesLabel,
  queueIndexerLabel,
  queueStateLabel,
  queueStateTone,
  queueTimelineTime,
} from '../../api/queue';
import { progressLabel } from '../../api/queueStream';
import { formatBytes } from '../../api/releases';
import type { QueueItemDTO, TorrentProgressDTO } from '../../api/types';

/**
 * One queue row (task T7.3, context added in T9.12, live numbers in T24.1).
 *
 * Top line: state, the anime by name (linked to its series page), the episode label, the size,
 * attempts and the short id. Second line: the release provenance — indexer, verbatim release
 * title, the torrent page when the guid is an absolute URL, and the infohash. Third line: the
 * states the item actually walked, each with its local time; a state with no transition is absent
 * rather than printed with a placeholder. `lastError` closes the row as before.
 *
 * A row whose torrent the client is carrying (`published`, or the legacy `downloading`) shows the
 * live sample of its torrent, joined by infohash: a bar plus one line of numbers, painted `warning`
 * when the sample is old or the upstream is not live. With no sample yet it shows an indeterminate
 * bar and `aguardando amostra`, so "no data" never looks like "0 %". Every other state renders
 * exactly what it rendered before — no bar, no placeholder.
 *
 * Both actions are always rendered and disabled when the current state does not allow them, so the
 * user can see that the action exists and understand it is unavailable instead of guessing where
 * the button went. The predicates come from `api/queue.ts`, the same ones the page uses.
 */

export interface QueueRowProps {
  item: QueueItemDTO;
  busy?: boolean;
  onRetry: (item: QueueItemDTO) => void;
  onCancel: (item: QueueItemDTO) => void;
  /** Opens the pack-file modal; the button is absent when the page does not pass it (T9.20). */
  onFiles?: (item: QueueItemDTO) => void;
  /** Live sample of this row's torrent, joined on `item.source.infoHash` (T24.1). */
  progress?: TorrentProgressDTO;
  /** Whether the page judged that sample stale or the upstream not live; paints the bar warning. */
  progressStale?: boolean;
}

const metaStyle: CSSProperties = { color: 'var(--ui-text-3)', fontSize: 12 };

const titleLinkStyle: CSSProperties = { fontWeight: 600 };

const releaseTitleStyle: CSSProperties = {
  ...metaStyle,
  flex: '1 1 240px',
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
  progress,
  progressStale = false,
}: QueueRowProps): ReactElement {
  const retryable = canRetry(item.state);
  const cancellable = canCancel(item.state);

  return (
    <Card padding="sm">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <Badge tone={queueStateTone(item.state)} variant="soft" dot>
            {queueStateLabel(item.state)}
          </Badge>
          <a className="app-link" href={`/series/${item.series.id}`} style={titleLinkStyle}>
            {item.series.title}
          </a>
          <span style={metaStyle}>{queueEpisodesLabel(item.season, item.episodes)}</span>
          {item.source !== null ? (
            <span style={metaStyle}>{formatBytes(item.source.size)}</span>
          ) : null}
          <span style={metaStyle}>Tentativas: {item.attempts}</span>
          <span style={{ ...metaStyle, fontFamily: 'monospace' }}>{item.id.slice(0, 8)}</span>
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
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <Badge tone="neutral" variant="outline">
              {queueIndexerLabel(item.source.indexer)}
            </Badge>
            <span style={releaseTitleStyle} title={item.source.title}>
              {item.source.title}
            </span>
            {item.source.pageUrl !== null ? (
              <a
                className="app-link"
                href={item.source.pageUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                Página do torrent
              </a>
            ) : null}
            {item.source.infoHash !== null ? (
              <span style={hashStyle} title={item.source.infoHash}>
                {item.source.infoHash.slice(0, 12)}
              </span>
            ) : null}
          </div>
        ) : null}

        {item.timeline.length > 0 ? (
          <div aria-label="Linha do tempo" style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            {item.timeline.map((entry) => (
              <span key={`${entry.state}-${entry.at}`} style={metaStyle} title={entry.at}>
                {queueStateLabel(entry.state)} {queueTimelineTime(entry.at)}
              </span>
            ))}
          </div>
        ) : null}

        {item.translation !== null ? (
          <span style={metaStyle}>Tradução: {item.translation.status}</span>
        ) : null}

        {item.lastError !== null && item.lastError !== '' ? (
          <span style={errorStyle}>{item.lastError}</span>
        ) : null}

        <div style={{ display: 'flex', gap: 8 }}>
          <Button
            size="sm"
            variant="secondary"
            disabled={!retryable || busy}
            onClick={() => onRetry(item)}
          >
            Tentar novamente
          </Button>
          {onFiles !== undefined ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || item.source?.infoHash == null}
              onClick={() => onFiles(item)}
            >
              Arquivos
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="danger"
            disabled={!cancellable || busy}
            onClick={() => onCancel(item)}
          >
            Cancelar
          </Button>
        </div>
      </div>
    </Card>
  );
}
