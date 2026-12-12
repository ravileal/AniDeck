import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';
import { HubCommandError } from './hub-command.port.js';
import type { HubCommandInput, HubCommandPort, HubCommandResult } from './hub-command.port.js';
import { toHubCommandResult } from './hub-command.envelope.js';
import { fetchWithTrace } from './trace-fetch.js';

/**
 * HTTP adapter for the hub's synchronous `POST /run` (T28.3, contract frozen by T28.1).
 *
 * One request per call, `AbortSignal.timeout(timeoutMs)` as the hard budget, and a typed
 * `HubCommandError` for every way the hub can fail: non-2xx, unreachable, HTTP timeout and a 200
 * whose body is not the documented envelope. Nothing is retried — a probe is cheap and the
 * watchdog's interval is the retry — and nothing is guessed: `result` passes through verbatim.
 *
 * Reading that 200 body is `toHubCommandResult`, which lives in `hub-command.envelope.ts` (one
 * small check per field) and is re-exported here, so every caller keeps importing it from this
 * module.
 */
export { toHubCommandResult } from './hub-command.envelope.js';

@Injectable()
export class HubCommandClient implements HubCommandPort {
  private readonly baseUrl: string;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.baseUrl = config.hubUrl.replace(/\/+$/, '');
  }

  async run(input: HubCommandInput): Promise<HubCommandResult> {
    let response: Response;
    try {
      response = await this.post(input);
    } catch (error) {
      throw new HubCommandError(null, describe(error));
    }

    if (!response.ok) {
      throw new HubCommandError(response.status, await reasonOf(response));
    }

    return toHubCommandResult(await this.body(response));
  }

  /** The one request; the timeout signal is what turns a hung hub into a typed failure. */
  private post(input: HubCommandInput): Promise<Response> {
    return fetchWithTrace(`${this.baseUrl}/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        command: input.command,
        event: input.event,
        timeout_ms: input.timeoutMs,
      }),
      signal: AbortSignal.timeout(input.timeoutMs),
    });
  }

  private async body(response: Response): Promise<unknown> {
    try {
      return await response.json();
    } catch (error) {
      throw new HubCommandError(response.status, `invalid JSON: ${describe(error)}`);
    }
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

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
