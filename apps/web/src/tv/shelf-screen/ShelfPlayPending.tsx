import type { ReactElement } from 'react';
import { TvLoading } from '../TvLoading';
import type { ShelfPlayPendingView } from './useShelfPlay';

/**
 * The watch-and-wait overlay of the shelf (S49): an episode press that queued the download
 * instead of playing paints the wait here — the shared loading block, or the failure sentence
 * — until the player opens or the sentence has had its seconds. Fixed to the shelf scroller's
 * box, below the bar, so the bar stays reachable while the episode prepares.
 */
export function ShelfPlayPending({
  pending,
}: {
  pending: ShelfPlayPendingView | null;
}): ReactElement | null {
  if (pending === null) return null;
  return (
    <div
      className="tv-shelf-play-pending"
      data-testid="tv-shelf-play-pending"
      role={pending.error ? 'alert' : 'status'}
    >
      {pending.error ? (
        <p className="tv-shelf-play-pending-message">{pending.message}</p>
      ) : (
        <TvLoading label={pending.message} />
      )}
    </div>
  );
}
