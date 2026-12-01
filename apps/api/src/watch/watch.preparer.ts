import { Inject, Injectable, Logger } from '@nestjs/common';
import { QUEUE_REPOSITORY } from '../db/nest.providers.js';
import type { QueueRepository } from '../db/ports.js';
import { PlayerService } from '../player/player.service.js';
import { PhaseRecorder } from './watch.phase.js';

/**
 * The background half of `POST …/watch` (T71).
 *
 * The submission used to do this inline — `listTorrents`, `addTorrent` (which the player may answer
 * only after a minute of metadata), `listTorrents` again and the playback resolution — and the sum
 * of those ceilings outlived the web client's 30 s budget, so the screen showed "Sem conexão com o
 * tracker / signal is aborted without reason" while the server went on and finished the add.
 *
 * Now the route answers as soon as the queue row exists and this service runs the same
 * `PlayerService.preparePlayback` call in the background, recording its outcome on that row:
 *
 * - `preparing` while it runs (written by the caller, before the response);
 * - `ready` when the player took the torrent and a playback resolved — the phase the screens read as
 *   `downloading`;
 * - `failed` with `player_unavailable` / `magnet_unavailable` / `player_disabled`, which is the only
 *   way an error ever reaches the user on this path.
 *
 * Two properties are deliberate:
 *
 * 1. **One preparation per row.** A second click while the first is in flight joins it instead of
 *    adding the torrent twice; the map is keyed by the queue row.
 * 2. **Nothing throws.** A player that is off must never surface as a failed request: the row says
 *    why, the route already answered, and the screen prints the queue's reason.
 */
@Injectable()
export class WatchPreparer {
  private readonly logger = new Logger(WatchPreparer.name);
  /** Row id → the preparation still running for it. */
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly phases: PhaseRecorder;

  constructor(
    @Inject(PlayerService) private readonly player: PlayerService,
    @Inject(QUEUE_REPOSITORY) private readonly queue: QueueRepository,
  ) {
    this.phases = new PhaseRecorder(this.queue, this.logger);
  }

  /**
   * Starts (or joins) the preparation of one queue row. Returns immediately: the caller is a route
   * that has already answered.
   *
   * `claim` decides whether the phase is written as `preparing` first. A row the player already
   * prepared keeps its `ready`/`downloading` phase while the call re-checks it, so a second click
   * does not make the screen fall back from progress to the holding state.
   */
  start(input: PrepareRequest, options: { claim?: boolean } = {}): void {
    if (this.inFlight.has(input.queueItemId)) return;

    const run = this.prepare(input, options.claim ?? true)
      .catch((error: unknown) => {
        // `prepare` handles its own failures; this is the belt for a bug in it.
        this.logger.error(
          `preparation of ${input.queueItemId} threw: ${error instanceof Error ? error.message : String(error)}`,
        );
      })
      .finally(() => {
        this.inFlight.delete(input.queueItemId);
      });

    this.inFlight.set(input.queueItemId, run);
  }

  /** Resolves when every preparation started so far has settled — the tests' only clock. */
  async whenIdle(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.all([...this.inFlight.values()]);
    }
  }

  /** Whether a preparation is running for this row (also what the tests assert on). */
  isPreparing(queueItemId: string): boolean {
    return this.inFlight.has(queueItemId);
  }

  private async prepare(input: PrepareRequest, claim: boolean): Promise<void> {
    if (claim) await this.phases.record(input.queueItemId, 'preparing', null);

    try {
      const prepared = await this.player.preparePlayback({
        hash: input.hash,
        magnet: input.magnet,
        episodeId: input.episodeId,
        queueItemId: input.queueItemId,
        title: input.title,
        ...(input.origin === undefined ? {} : { origin: input.origin }),
      });
      await this.settle(input, prepared);
    } catch (error) {
      await this.fail(input, error);
    }
  }

  /** The player answered: `present`/`added` is ready, anything else is a preparation failure. */
  private async settle(
    input: PrepareRequest,
    prepared: Awaited<ReturnType<PlayerService['preparePlayback']>>,
  ): Promise<void> {
    const status = prepared.status;
    if (status === 'present' || status === 'added') {
      await this.phases.record(input.queueItemId, 'ready', null);
      this.logger.log(
        `watch: ${input.queueItemId} is ready in the player (${status}, torrent ${input.hash ?? 'none'})`,
      );
      return;
    }

    const reason =
      prepared.playback.reason ??
      (status === 'magnet_unavailable' ? 'magnet_unavailable' : 'player_unavailable');
    await this.phases.record(input.queueItemId, 'failed', reason);
    this.logger.warn(
      `watch: player could not prepare ${input.queueItemId} (torrent ${input.hash ?? 'none'}, ${status})`,
    );
  }

  /** A thrown preparation: `player_disabled` is a reason for the row, never a network failure. */
  private async fail(input: PrepareRequest, error: unknown): Promise<void> {
    // `preparePlayback` refuses with 503 `player_disabled` when the stack has no player: that is a
    // reason for the row, never a reason for the submission to look like a network failure.
    const reason =
      error instanceof Error && /player_disabled/.test(error.message)
        ? 'player_disabled'
        : 'player_unavailable';
    await this.phases.record(input.queueItemId, 'failed', reason);
    this.logger.warn(
      `watch: preparation of ${input.queueItemId} failed (${reason}): ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

/** Everything the player half of the route needs, resolved by `WatchService` from the grabbed row. */
export interface PrepareRequest {
  /** Queue row the preparation belongs to — the key of the dedup and of every phase write. */
  queueItemId: string;
  hash: string | null;
  magnet: string | null;
  episodeId: string | null;
  title: string;
  origin?: string;
}
