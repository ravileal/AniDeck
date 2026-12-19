import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { fetchWithTrace } from '../common/trace-fetch.js';
import {
  LogsError,
  logsTransportFailure,
  logsUnavailable,
  sanitizeHubError,
} from './logs.errors.js';
import { buildLogsSearch } from './logs.query.js';
import type { RawLogsQuery } from './logs.query.js';
import type { LogsPage, LogsStatus } from './logs.types.js';

export const LOGS_UPSTREAM_TIMEOUT_MS = 8_000;
export const LOGS_STATUS_TIMEOUT_MS = 1_500;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const jsonOrNull = async (response: Response): Promise<unknown> => {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
};

/**
 * The single HTTP client of the hub logs API (spec 56).
 *
 * It always sends `x-log-token`, always forces `service=anideck`, and maps every upstream failure
 * into the small set of sanitized `LogsError`s the controller answers. No upstream URL, token or
 * raw body is ever embedded in a thrown message.
 */
@Injectable()
export class LogsClient {
  private readonly hubUrl: string;
  private readonly token: string;
  private readonly upstreamTimeoutMs: number;
  private readonly statusTimeoutMs: number;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.hubUrl = config.hubUrl.replace(/\/+$/, '');
    this.token = config.hubLogsToken ?? '';
    this.upstreamTimeoutMs = LOGS_UPSTREAM_TIMEOUT_MS;
    this.statusTimeoutMs = LOGS_STATUS_TIMEOUT_MS;
  }

  private requireToken(): string {
    if (this.token === '') throw logsUnavailable();
    return this.token;
  }

  private async fetchJson(path: string, search: URLSearchParams): Promise<Response> {
    const token = this.requireToken();
    let response: Response;
    try {
      response = await fetchWithTrace(`${this.hubUrl}${path}?${search.toString()}`, {
        headers: { accept: 'application/json', 'x-log-token': token },
        signal: AbortSignal.timeout(this.upstreamTimeoutMs),
      });
    } catch {
      throw logsTransportFailure();
    }
    return this.assertOk(response);
  }

  /** Maps a non-2xx upstream answer into the documented proxy errors. */
  private async assertOk(response: Response): Promise<Response> {
    if (response.ok) return response;
    if (response.status === 401 || response.status === 403) {
      await response.arrayBuffer().catch(() => undefined);
      throw new LogsError(502, 'logs_upstream_auth');
    }
    if (response.status === 400) {
      const body = await jsonOrNull(response);
      throw new LogsError(400, sanitizeHubError(body));
    }
    await response.arrayBuffer().catch(() => undefined);
    throw new LogsError(502, 'logs_upstream_error');
  }

  async list(query: RawLogsQuery): Promise<LogsPage> {
    const response = await this.fetchJson('/logs', buildLogsSearch(query));
    try {
      return (await response.json()) as LogsPage;
    } catch {
      throw new LogsError(502, 'logs_upstream_error');
    }
  }

  async export(query: RawLogsQuery): Promise<string> {
    const response = await this.fetchJson('/logs/export', buildLogsSearch(query));
    try {
      return await response.text();
    } catch {
      throw new LogsError(502, 'logs_upstream_error');
    }
  }

  /**
   * Opens the upstream SSE stream and validates it before the controller writes any header, so
   * auth/transport/validation failures still answer JSON.
   */
  async openStream(
    query: RawLogsQuery,
    lastEventId: string | undefined,
    clientSignal: AbortSignal,
  ): Promise<Response> {
    const token = this.requireToken();
    const headers: Record<string, string> = {
      accept: 'text/event-stream',
      'x-log-token': token,
    };
    if (lastEventId !== undefined) headers['last-event-id'] = lastEventId;

    const controller = new AbortController();
    const abort = (): void => controller.abort();
    if (clientSignal.aborted) controller.abort();
    else clientSignal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, this.upstreamTimeoutMs);
    timer.unref?.();

    let response: Response;
    try {
      const search = buildLogsSearch(query, ['after']);
      response = await fetchWithTrace(`${this.hubUrl}/logs/stream?${search.toString()}`, {
        headers,
        signal: controller.signal,
      });
    } catch {
      clearTimeout(timer);
      throw logsTransportFailure();
    }
    clearTimeout(timer);
    const checked = await this.assertOk(response).finally(() => {
      if (clientSignal.aborted) controller.abort();
    });
    if (checked.body === null) throw new LogsError(502, 'logs_upstream_error');
    return checked;
  }

  /** Short `/health` probe used by the screen's status pill; a down hub is `live:false`, not 5xx. */
  async status(): Promise<LogsStatus> {
    const token = this.requireToken();
    const checkedAt = new Date().toISOString();
    const down: LogsStatus = { live: false, uptime_s: null, version: null, checked_at: checkedAt };
    let response: Response;
    try {
      response = await fetchWithTrace(`${this.hubUrl}/health`, {
        headers: { accept: 'application/json', 'x-log-token': token },
        signal: AbortSignal.timeout(this.statusTimeoutMs),
      });
    } catch {
      return down;
    }
    if (!response.ok) {
      await response.arrayBuffer().catch(() => undefined);
      return down;
    }
    const body = await jsonOrNull(response);
    if (!isRecord(body)) return { ...down, live: true };
    return {
      live: body['ok'] !== false,
      uptime_s: readUptime(body['uptime_s']),
      version: readVersion(body['version']),
      checked_at: checkedAt,
    };
  }
}

const readUptime = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;

const readVersion = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
