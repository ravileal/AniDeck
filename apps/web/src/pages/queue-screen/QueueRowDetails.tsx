import type { ReactElement } from 'react';
import { Badge, ProgressBar } from '@ravileal/ui';
import { LinkIcon } from '../components/icons';
import type {
  QueueRowFile,
  QueueRowProgress,
  QueueRowSource,
  QueueRowState,
  QueueRowTimelineEntry,
} from './queueRowState';
import {
  errorStyle,
  fileNameStyle,
  fileLineStyle,
  filesBoxStyle,
  lineStyle,
  metaStyle,
  progressBoxStyle,
  releaseLinkStyle,
  releaseTitleStyle,
  releaseTitleTextStyle,
} from './queueRowStyles';

/**
 * Everything the row says below its first line: the live sample of a torrent the client is
 * carrying, the release it came from, the files the importer placed, the states it walked with the
 * subtitle verdict, and the one error sentence the api has for it.
 *
 * Each piece takes only the fact it prints, so the row itself composes them with one `=== null`
 * each and no piece can grow a second condition about a neighbour.
 */

/** The bar plus its numbers: an absent sample is indeterminate, never "0 %". */
export function QueueRowProgressBar({ progress }: { progress: QueueRowProgress }): ReactElement {
  return (
    <div style={progressBoxStyle}>
      <ProgressBar
        value={progress.percent === null ? undefined : progress.percent}
        max={100}
        size="sm"
        tone={progress.stale ? 'warning' : 'accent'}
        label="Progresso do download"
      />
      <span style={metaStyle}>{progress.label}</span>
    </div>
  );
}

/** The release provenance: indexer, verbatim title, and the torrent page when one exists. */
export function QueueRowRelease({ source }: { source: QueueRowSource }): ReactElement {
  return (
    <div style={lineStyle}>
      <Badge tone="neutral" variant="outline">
        {source.indexer}
      </Badge>
      {source.pageUrl === null ? (
        <span style={releaseTitleStyle} title={source.title}>
          {source.title}
        </span>
      ) : (
        <a
          className="app-link"
          href={source.pageUrl}
          target="_blank"
          rel="noopener noreferrer"
          title={source.title}
          style={releaseLinkStyle}
        >
          <span style={releaseTitleTextStyle}>{source.title}</span>
          <LinkIcon />
        </a>
      )}
    </div>
  );
}

/** The files the importer saved, one per line, each with its own size and the full path on hover. */
export function QueueRowFiles({ files }: { files: readonly QueueRowFile[] }): ReactElement {
  return (
    <div style={filesBoxStyle}>
      {files.map((file) => (
        <span key={file.key} style={fileLineStyle} title={file.path}>
          {/* Documented as a basename; the helper also keeps a whole library path readable. */}
          <span style={fileNameStyle}>{file.name}</span>
          <span>{file.size}</span>
        </span>
      ))}
    </div>
  );
}

/** The states the item walked, plus the subtitle verdict when the pipeline reported one. */
export function QueueRowHistoryLine({
  timeline,
  translation,
}: {
  timeline: readonly QueueRowTimelineEntry[];
  translation: { text: string; title: string } | null;
}): ReactElement {
  return (
    <div style={{ ...lineStyle, gap: 10 }}>
      {timeline.length === 0 ? null : (
        <div aria-label="Linha do tempo" style={{ ...lineStyle, gap: 10 }}>
          {timeline.map((entry) => (
            <span key={entry.key} style={metaStyle} title={entry.at}>
              {entry.text}
            </span>
          ))}
        </div>
      )}
      {translation === null || translation.text === '' ? null : (
        <span style={metaStyle} title={translation.title}>
          {translation.text}
        </span>
      )}
    </div>
  );
}

export function QueueRowDetails({ row }: { row: QueueRowState }): ReactElement {
  const hasHistory = row.timeline.length > 0 || row.translation !== null;
  return (
    <>
      {row.progress === null ? null : <QueueRowProgressBar progress={row.progress} />}
      {row.source === null ? null : <QueueRowRelease source={row.source} />}
      {row.files.length === 0 ? null : <QueueRowFiles files={row.files} />}
      {hasHistory ? (
        <QueueRowHistoryLine timeline={row.timeline} translation={row.translation} />
      ) : null}
      {row.error === null ? null : <span style={errorStyle}>{row.error}</span>}
    </>
  );
}
