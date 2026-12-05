import type { ReactElement } from 'react';
import { TvFailureDialog } from '../failure-modal/TvFailureDialog';
import type { TvEpisodeRow } from './row';

/**
 * The failure's dialog for the season, bound to the row that opened it (T85).
 *
 * `EpisodeList` owns *which* row asked; this host owns the answer: the row's own reason
 * (`card.reason`), whether another attempt can change the outcome (`card.retryable`), and the route
 * back to the screen's retry. It renders nothing while no row asks, which is what makes the dialog's
 * ring take the focus afresh on every open instead of once per screen.
 */

export interface FailureDialogHostProps {
  rows: readonly TvEpisodeRow[];
  /** `row.key` of the failure on screen, or `null` while the dialog is closed. */
  activeKey: string | null;
  /** The screen's retry for one row — the same verb the card's `Tentar novamente` runs. */
  onRetry: (row: TvEpisodeRow) => void;
  onClose: () => void;
}

export function FailureDialogHost({
  rows,
  activeKey,
  onRetry,
  onClose,
}: FailureDialogHostProps): ReactElement | null {
  const row =
    activeKey === null ? null : (rows.find((candidate) => candidate.key === activeKey) ?? null);
  if (row === null) return null;
  const failed = row.card.kind === 'failed' ? row.card : null;

  return (
    <TvFailureDialog
      code={row.code}
      title={row.title}
      reason={failed?.reason ?? null}
      onRetry={
        failed?.retryable === true
          ? () => {
              onRetry(row);
              onClose();
            }
          : undefined
      }
      onClose={onClose}
    />
  );
}
