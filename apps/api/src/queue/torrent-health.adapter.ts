import { Inject, Injectable, Logger } from '@nestjs/common';
import { HUB_COMMAND_PORT } from '../common/hub-command.port.js';
import type { HubCommandPort } from '../common/hub-command.port.js';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { toTorrentHealth } from './dto/torrent-health.dto.js';
import type { TorrentHealth } from './dto/torrent-health.dto.js';
import type { TorrentHealthInput, TorrentHealthPort } from './torrent-health.port.js';

/**
 * `torrent-health` adapter: one synchronous hub command, validated through the pure DTO (T28.3).
 *
 * The command name and the event shape are the frozen T28.2 contract (`info_hash`, `download_id`).
 * Every failure path answers `null`: hub down, `/run` refused, the command exited non-zero, stdout
 * was not JSON or the JSON was not the documented subset. The watchdog logs the miss; nothing here
 * throws into an interval.
 */
@Injectable()
export class TorrentHealthAdapter implements TorrentHealthPort {
  private readonly logger = new Logger(TorrentHealthAdapter.name);

  constructor(
    @Inject(HUB_COMMAND_PORT) private readonly hub: HubCommandPort,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async probe(input: TorrentHealthInput): Promise<TorrentHealth | null> {
    try {
      const outcome = await this.hub.run({
        command: 'torrent-health',
        event: { info_hash: input.infoHash, download_id: input.downloadId },
        timeoutMs: this.config.torrentWatchdogProbeTimeoutMs,
      });
      const health = toTorrentHealth(outcome.result);
      if (health === null) {
        this.logger.warn(
          `torrent-health answered nothing usable for ${input.downloadId} ` +
            `(exit ${outcome.exitCode ?? 'killed'}${outcome.timedOut ? ', timed out' : ''})`,
        );
      }
      return health;
    } catch (error) {
      this.logger.warn(
        `torrent-health failed for ${input.downloadId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }
}
