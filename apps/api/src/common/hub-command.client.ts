import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { HubCommandError } from './hub-command.port.js';
import type { HubCommandInput, HubCommandPort, HubCommandResult } from './hub-command.port.js';

/**
 * HTTP adapter for the hub's synchronous `POST /run` (T28.3, contract frozen by T28.1).
 *
 * One request per call, `AbortSignal.timeout(timeoutMs)` as the hard budget, and a typed
 * `HubCommandError` for every way the hub can fail: non-2xx, unreachable, HTTP timeout and a 200
 * whose body is not the documented envelope. Nothing is retried — a probe is cheap and the
 * watchdog's interval is the retry — and nothing is guessed: `result` passes through verbatim.
 */
@Injectable()
export class HubCommandClient implements HubCommandPort {
  private readonly baseUrl: string;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.baseUrl = config.hubUrl.replace(/\/+$/, '');
  }

  async run(input: HubCommandInput): Promise<HubCommandResult> {
    const url = `${this.baseUrl}/run`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          command: input.command,
          event: input.event,
          timeout_ms: input.timeoutMs,
        }),
        signal: AbortSignal.timeout(input.timeoutMs),
      });
    } catch (error) {
      throw new HubCommandError(null, describe(error));
    }

    if (!response.ok) {
      throw new HubCommandError(response.status, await reasonOf(response));
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      throw new HubCommandError(response.status, `invalid JSON: ${describe(error)}`);
    }
    return toHubCommandResult(payload);
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The hub's documented 200 body, or a typed failure. A missing/mistyped field is a broken contract
 * and must not become a silently defaulted exit code: the watchdog would then read it as "the
 * probe answered", which is exactly the false confidence this task exists to remove.
 */
export const toHubCommandResult = (payload: unknown): HubCommandResult => {
  if (!isRecord(payload)) throw new HubCommandError(200, 'response is not a JSON object');

  const exitCode = payload.exit_code;
  if (typeof payload.ok !== 'boolean') throw new HubCommandError(200, 'missing boolean ok');
  if (!(exitCode === null || (typeof exitCode === 'number' && Number.isFinite(exitCode)))) {
    throw new HubCommandError(200, 'missing numeric exit_code');
  }
  if (typeof payload.timed_out !== 'boolean') {
    throw new HubCommandError(200, 'missing boolean timed_out');
  }
  if (typeof payload.ms !== 'number' || !Number.isFinite(payload.ms)) {
    throw new HubCommandError(200, 'missing numeric ms');
  }
  if (typeof payload.stdout !== 'string') {
    throw new HubCommandError(200, 'missing string stdout');
  }

  return {
    ok: payload.ok,
    exitCode,
    timedOut: payload.timed_out,
    ms: payload.ms,
    stdout: payload.stdout,
    result: payload.result ?? null,
  };
};

/** The error body's `error` when it is a string, else the status text. */
const reasonOf = async (response: Response): Promise<string> => {
  try {
    const body: unknown = await response.json();
    if (isRecord(body) && typeof body.error === 'string' && body.error.trim() !== '') {
      return body.error;
    }
  } catch {
    // Fall through to the status text: an HTML/proxy error page is not a JSON reason.
  }
  return response.statusText.trim() === '' ? 'request refused' : response.statusText;
};

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
