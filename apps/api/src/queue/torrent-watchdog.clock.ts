import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { HUB_ACTIVITY_PORT } from '../common/hub-activity.port.js';
import type { HubActivityPort } from '../common/hub-activity.port.js';

/**
 * Slug of the hub activity that owns the watchdog's cadence (T28.5).
 *
 * Declared in the topology file of every deploy — `torrent.watchdog.tick` every 60 s, delivered to
 * `POST /api/v1/events/torrent.watchdog.tick`. It is a contract constant, not a knob: two api
 * instances or a renamed slug would silently leave the watchdog dead, and there is nothing to tune
 * here that the topology cannot express better.
 */
export const TORRENT_WATCHDOG_ACTIVITY = 'torrent-watchdog-tick';

/**
 * On/off switch of the hub clock, from the api's side (T28.5).
 *
 * The activity is the only thing that makes the watchdog fire, and a paused activity stays paused
 * across hub restarts (the hub never rewrites a manual pause). That is the whole reason this class
 * exists instead of a bare `fetch` at each call site: the api has to remember what it asked for,
 * so that a grab storm resumes once, a failing hub is retried on the next event, and a boot with an
 * empty queue leaves the hub quiet.
 *
 * `active` is the state this process last *successfully* put the activity in — `null` before the
 * first call. A failed call does not update it, which is what makes the next call a retry.
 */
@Injectable()
export class TorrentWatchdogClock {
  private readonly logger = new Logger(TorrentWatchdogClock.name);
  private active: boolean | null = null;

  constructor(
    @Inject(HUB_ACTIVITY_PORT) private readonly hub: HubActivityPort,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** A row is in flight: the hub must keep ticking. Refused when `TORRENT_WATCHDOG=0`. */
  async wake(): Promise<void> {
    if (!this.config.torrentWatchdog) return;
    await this.set(true);
  }

  /** Nothing is in flight (or the watchdog is disabled): stop the hub clock. */
  async sleep(): Promise<void> {
    await this.set(false);
  }

  /** The state this process believes the activity is in; `null` = never asked. */
  get known(): boolean | null {
    return this.active;
  }

  private async set(want: boolean): Promise<void> {
    if (this.active === want) return;
    const accepted = await this.hub.setActive(TORRENT_WATCHDOG_ACTIVITY, want);
    if (!accepted) {
      // The hub keeps ticking (or stays quiet) until the next event retries; nothing is fatal.
      this.logger.warn(
        `could not ${want ? 'resume' : 'pause'} ${TORRENT_WATCHDOG_ACTIVITY}; will retry`,
      );
      return;
    }
    this.active = want;
    this.logger.log(`${TORRENT_WATCHDOG_ACTIVITY} ${want ? 'resumed' : 'paused'}`);
  }
}
