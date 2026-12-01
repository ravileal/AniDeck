import type { ReactElement } from 'react';
import { Badge } from '@ravileal/ui';
import { episodeProgressLabel } from '../../api/series';
import type { EpisodeDTO } from '../../api/types';
import { ClockIcon } from '../components/icons';
import {
  episodeStatusLabel,
  episodeStatusTone,
  isFutureEpisode,
  playerFailureReason,
} from './episodeStatus';

/**
 * The status badge, plus the time left on an episode that has a file and is not watched yet (T45).
 * The progress line is invisible without a file, so deleting the file turns the row back into a
 * plain state instead of a resume-shaped promise.
 */

/** A badge that opens the download details keeps the badge's look and adds no layout on focus. */
const statusTriggerStyle = {
  display: 'inline-flex',
  background: 'none',
  border: 0,
  padding: 0,
  font: 'inherit',
  color: 'inherit',
  cursor: 'pointer',
  textDecoration: 'none',
  borderRadius: 999,
} as const;

const progressLineStyle = {
  display: 'block',
  marginTop: 4,
  color: 'var(--muted)',
  fontSize: 12,
  fontVariantNumeric: 'tabular-nums',
} as const;

export interface EpisodeStatusCellProps {
  episode: EpisodeDTO;
  code: string;
  finished: boolean;
  onDetails: (episode: EpisodeDTO) => void;
}

function statusBadge(episode: EpisodeDTO, finished: boolean): ReactElement {
  return (
    <Badge variant="soft" tone={episodeStatusTone(episode, finished)}>
      {isFutureEpisode(episode, finished) ? <ClockIcon /> : null}
      {episodeStatusLabel(episode, finished)}
    </Badge>
  );
}

export function EpisodeStatusCell({
  episode,
  code,
  finished,
  onDetails,
}: EpisodeStatusCellProps): ReactElement {
  const badge = statusBadge(episode, finished);
  const progressLine = episodeProgressLabel(episode);
  const hasDetails =
    episode.hasFile || (episode.download !== null && episode.download !== undefined);
  // T47: a preparation failure carries its reason, so the badge says why and not only what.
  const hint = playerFailureReason(episode.playback?.reason);

  return (
    <>
      {hasDetails ? (
        <button
          type="button"
          style={statusTriggerStyle}
          aria-label={`Detalhes do download de ${code}`}
          title={hint ?? `Detalhes do download de ${code}`}
          onClick={(event) => {
            event.stopPropagation();
            onDetails(episode);
          }}
        >
          {badge}
        </button>
      ) : (
        badge
      )}
      {progressLine === null ? null : <span style={progressLineStyle}>{progressLine}</span>}
    </>
  );
}
