import type { ReactElement } from 'react';
import { Badge, Tooltip } from '@ravileal/ui';
import type { QueueRowState } from './queueRowState';
import { hashStyle, metaStyle, titleLinkStyle } from './queueRowStyles';

/**
 * The row's first line up to the actions: what it is (state, dropped torrent), which torrent
 * (infohash), which episode, which series, how much and how many retries. Every `null` here is a
 * fact the row does not have, so nothing is printed as a placeholder.
 */

function SwapChip({ chip }: { chip: { label: string; title: string } }): ReactElement {
  return (
    <Tooltip delay={0} content={chip.title}>
      <Badge tone="warning" variant="soft">
        {chip.label}
      </Badge>
    </Tooltip>
  );
}

export function QueueRowIdentity({ row }: { row: QueueRowState }): ReactElement {
  return (
    <>
      <Badge tone={row.tone} variant="soft" dot>
        {row.label}
      </Badge>
      {row.swapChip === null ? null : <SwapChip chip={row.swapChip} />}
      {row.infoHash === null ? null : (
        <span style={hashStyle} title={row.infoHash}>
          {row.infoHash.slice(0, 12)}
        </span>
      )}
      <Badge tone="accent" variant="soft" style={{ fontWeight: 600 }}>
        {row.episodesLabel}
      </Badge>
      <a className="app-link" href={`/series/${row.seriesId}`} style={titleLinkStyle}>
        {row.seriesTitle}
      </a>
      {row.sizeLabel === null ? null : <span style={metaStyle}>{row.sizeLabel}</span>}
      {row.retriesLabel === null ? null : <span style={metaStyle}>{row.retriesLabel}</span>}
      <span style={{ ...metaStyle, fontFamily: 'monospace' }}>{row.idShort}</span>
    </>
  );
}
