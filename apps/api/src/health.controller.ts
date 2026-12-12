import { Controller, Get, Inject } from '@nestjs/common';
import { APP_CONFIG } from './config/config.module.js';
import type { AppConfig } from './config/config.js';
import { DATABASE_CONTEXT } from './db/nest.providers.js';
import type { DatabaseContext } from './db/index.js';
import { fetchWithTrace } from './common/trace-fetch.js';

/**
 * `GET /health` (docs/contracts.md): always 200, reports the dependencies instead of failing.
 *
 * Budgets: the hub probe is capped at 1500 ms and the database probe at 1000 ms, run concurrently,
 * so the route answers in well under 3 s even when the hub accepts the connection and never replies
 * — the sandbox healthcheck and the gate must not hang on a wedged dependency.
 */

export type HealthState = 'ok' | 'down';

export interface HealthResponse {
  status: 'ok';
  db: HealthState;
  hub: HealthState;
  version: string;
}

export const DB_PROBE_TIMEOUT_MS = 1000;
export const HUB_PROBE_TIMEOUT_MS = 1500;

/** Resolves with `fallback` when `work` rejects or misses its deadline (never rejects). */
const withDeadline = async <T>(work: Promise<T>, fallback: T, timeoutMs: number): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<T>((resolveExpired) => {
    timer = setTimeout(() => resolveExpired(fallback), timeoutMs);
    timer.unref();
  });
  try {
    return await Promise.race([work.catch(() => fallback), expired]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

/** `GET ${HUB_URL}/health`; any transport error, timeout or non-2xx is reported as `down`. */
export const probeHub = async (
  hubUrl: string,
  timeoutMs: number = HUB_PROBE_TIMEOUT_MS,
): Promise<HealthState> => {
  const url = `${hubUrl.replace(/\/+$/, '')}/health`;
  try {
    const response = await fetchWithTrace(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json' },
    });
    // Drain the body so the socket is released even when the payload is not needed.
    await response.arrayBuffer().catch(() => undefined);
    return response.ok ? 'ok' : 'down';
  } catch {
    return 'down';
  }
};

@Controller('health')
export class HealthController {
  private readonly database: DatabaseContext;
  private readonly config: AppConfig;

  constructor(
    @Inject(DATABASE_CONTEXT) database: DatabaseContext,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.database = database;
    this.config = config;
  }

  @Get()
  async check(): Promise<HealthResponse> {
    const [db, hub] = await Promise.all([
      withDeadline(this.database.ping(), false, DB_PROBE_TIMEOUT_MS),
      withDeadline(
        probeHub(this.config.hubUrl, HUB_PROBE_TIMEOUT_MS),
        'down' as HealthState,
        HUB_PROBE_TIMEOUT_MS + 250,
      ),
    ]);

    return {
      status: 'ok',
      db: db ? 'ok' : 'down',
      hub,
      version: this.config.version,
    };
  }
}
