import type { CSSProperties, ReactElement } from 'react';
import { Badge } from '@ravileal/ui';
import type { PlaybackSubtitleBadge } from '../../../api/types';

/**
 * The two chips above the player box: the subtitle verdict and how the file is being served.
 *
 * The badge is only worn when there *is* a verdict. A read that failed has none — the surface below
 * carries the sentence — and painting "procurando legenda" next to an error would promise a search
 * that is not happening.
 */

const rowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 8,
};

const modeStyle: CSSProperties = { color: 'var(--ui-text-3)', fontSize: 12 };

export function PlaybackHeader({
  badge,
  modeLabel,
  failed,
}: {
  badge: PlaybackSubtitleBadge;
  modeLabel: string | null;
  failed: boolean;
}): ReactElement {
  return (
    <div style={rowStyle}>
      {failed ? null : (
        <Badge tone={badge.tone} variant="soft" dot>
          {badge.label}
        </Badge>
      )}
      {modeLabel === null ? null : <span style={modeStyle}>{modeLabel}</span>}
    </div>
  );
}
