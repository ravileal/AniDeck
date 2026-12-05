import type { ReactElement } from 'react';
import { Badge } from '@ravileal/ui';
import { episodeProgressLabel } from '../../api/series';
import { transferSentence } from '../../api/transfer';
import type { TransferVerdict } from '../../api/transfer';
import type { EpisodeDTO } from '../../api/types';
import { ClockIcon } from '../components/icons';
import {
  episodeStatusLabel,
  episodeStatusTone,
  isFutureEpisode,
  playerFailureReason,
} from './episodeStatus';

/**
 * What the `Status` cell paints: the badge (or none), the resume line, and the trigger that opens
 * the download's details.
 *
 * T85 split this out of `EpisodeStatusCell` for one reason and one only: a transfer the client
 * proves is moving has **no badge**, because its share already lives in the download button's border
 * and in the `%` inside it. That rule is a branch the cell did not have before, so it lives with the
 * badge it decides instead of growing the cell's condition count.
 */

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

export interface EpisodeStatusContentProps {
  episode: EpisodeDTO;
  code: string;
  finished: boolean;
  transfer: TransferVerdict | null;
  onDetails: (episode: EpisodeDTO) => void;
}

/** The badge, or `null` when the row's number is on the download button instead. */
function statusBadge(
  episode: EpisodeDTO,
  finished: boolean,
  transfer: TransferVerdict | null,
): ReactElement | null {
  const label = episodeStatusLabel(episode, finished, transfer);
  if (label === '') return null;
  return (
    <Badge variant="soft" tone={episodeStatusTone(episode, finished, transfer)}>
      {isFutureEpisode(episode, finished) ? <ClockIcon /> : null}
      {label}
    </Badge>
  );
}

export function EpisodeStatusContent({
  episode,
  code,
  finished,
  transfer,
  onDetails,
}: EpisodeStatusContentProps): ReactElement {
  const badge = statusBadge(episode, finished, transfer);
  const progressLine = episodeProgressLabel(episode);
  const openable = episode.hasFile || (episode.download ?? null) !== null;
  // T47: a preparation failure carries its reason, so the tooltip says why and not only what.
  const hint = playerFailureReason(episode.playback?.reason) ?? transferSentence(transfer);
  const label = `Detalhes do download de ${code}`;

  return (
    /*
     * One polite live region per row, mounted even when the badge is empty: a region that mounts
     * with its text never announces it, and a status that changes under a keyboard user is exactly
     * what the user cannot see. `display: contents` keeps the cell's layout untouched.
     */
    <span role="status" aria-live="polite" style={{ display: 'contents' }}>
      {openable && badge !== null ? (
        <button
          type="button"
          style={statusTriggerStyle}
          aria-label={label}
          title={hint ?? label}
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
    </span>
  );
}
