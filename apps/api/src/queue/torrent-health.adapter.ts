import { Inject, Injectable, Logger } from '@nestjs/common';
import { HUB_COMMAND_PORT } from '../common/hub-command.port.js';
import type { HubCommandPort } from '../common/hub-command.port.js';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { toTorrentHealthBatch } from './dto/torrent-health.dto.js';
import type { TorrentHealthBatch } from './dto/torrent-health.dto.js';
import type { TorrentHealthPort } from './torrent-health.port.js';

/**
 * `torrent-health` adapter: one synchronous hub command for the whole pass, validated through the
 * pure batch DTO (T28.3, one container per pass since T30.1).
 *
 * The command name and the event shape are the executor contract (`info_hashes[]`). Every failure
 * path answers `null`: hub down, `/run` refused, the command exited non-zero, stdout was not JSON or
 * the JSON carried no `torrents` array. The watchdog logs the miss; nothing here throws into a tick.
 */
@Injectable()
export class TorrentHealthAdapter implements TorrentHealthPort {
  private readonly logger = new Logger(TorrentHealthAdapter.name);

  constructor(
    @Inject(HUB_COMMAND_PORT) private readonly hub: HubCommandPort,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async probe(infoHashes: readonly string[]): Promise<TorrentHealthBatch | null> {
    if (infoHashes.length === 0) return { checkedAt: null, byHash: new Map() };

    try {
      const outcome = await this.hub.run({
        command: 'torrent-health',
        event: { info_hashes: [...infoHashes] },
        timeoutMs: this.config.torrentWatchdogProbeTimeoutMs,
      });
      const batch = toTorrentHealthBatch(outcome.result);
      if (batch === null) {
        this.logger.warn(
          `torrent-health answered nothing usable for ${infoHashes.length} hash(es) ` +
            `(exit ${outcome.exitCode ?? 'killed'}${outcome.timedOut ? ', timed out' : ''})`,
        );
        return null;
      }
      if (batch.byHash.size < infoHashes.length) {
        this.logger.warn(
          `torrent-health answered ${batch.byHash.size} of ${infoHashes.length} hash(es); ` +
            'the rest keep their strikes',
        );
      }
      return batch;
    } catch (error) {
      this.logger.warn(
        `torrent-health failed for ${infoHashes.length} hash(es): ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }
}
