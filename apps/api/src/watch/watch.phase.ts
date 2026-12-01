import type { Logger } from '@nestjs/common';
import type { QueueRepository } from '../db/ports.js';
import type { PrepareState } from '../db/types.js';

/**
 * Writes one preparation phase onto the queue row (T71).
 *
 * A vanished row is not an error: the user may have cancelled the download while the player was
 * still answering, and there is nothing left to record it on. A failed write only costs a log
 * line — the request already answered and the screen reads what the row carries.
 */
export class PhaseRecorder {
  constructor(
    private readonly queue: QueueRepository,
    private readonly logger: Logger,
  ) {}

  async record(queueItemId: string, state: PrepareState, error: string | null): Promise<void> {
    try {
      const updated = await this.queue.markPrepareState(queueItemId, state, error);
      if (updated === null) {
        this.logger.log(`watch: queue row ${queueItemId} is gone; preparation outcome dropped`);
      }
    } catch (failure) {
      this.logger.error(
        `watch: could not record ${state} on ${queueItemId}: ${
          failure instanceof Error ? failure.message : String(failure)
        }`,
      );
    }
  }
}
