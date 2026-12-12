import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import type { HubActivityPort } from './hub-activity.port.js';
import { fetchWithTrace } from './trace-fetch.js';

/**
 * HTTP adapter for the hub's `POST /activities/:slug/pause|resume` (T28.5).
 *
 * One short request, `AbortSignal.timeout` as the hard budget, and a boolean answer: the hub's two
 * routes are idempotent (pause sets `status=paused` and clears the next slot, resume sets
 * `status=active` with a fresh slot), so a repeated call is harmless and needs no bookkeeping on
 * this side. Every failure — unreachable, non-2xx, timeout — is a `false` plus one warning line; the
 * caller decides what to do with it and never sees an exception.
 */

/** The clock lives in the hub; a call that takes longer than this is not going to land in time. */
const HUB_ACTIVITY_TIMEOUT_MS = 5_000;

@Injectable()
export class HubActivityClient implements HubActivityPort {
  private readonly logger = new Logger(HubActivityClient.name);
  private readonly baseUrl: string;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.baseUrl = config.hubUrl.replace(/\/+$/, '');
  }

  async setActive(slug: string, active: boolean): Promise<boolean> {
    const action = active ? 'resume' : 'pause';
    const url = `${this.baseUrl}/activities/${encodeURIComponent(slug)}/${action}`;
    try {
      const response = await fetchWithTrace(url, {
        method: 'POST',
        signal: AbortSignal.timeout(HUB_ACTIVITY_TIMEOUT_MS),
      });
      if (response.ok) return true;
      this.logger.warn(`hub refused ${action} of activity ${slug} (HTTP ${response.status})`);
      return false;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`hub unreachable for ${action} of activity ${slug}: ${reason}`);
      return false;
    }
  }
}
