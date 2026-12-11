/**
 * The Transmission RPC transport (T9.20, T-orphan split it out of the adapter).
 *
 * The handshake, the hard timeout and the "every log line is not part of the payload" rule mirror
 * `executor/scripts/transmission-add.sh` in media-stack: Transmission answers `409` with an
 * `X-Transmission-Session-Id` header until the client echoes it back, so the first response is
 * discarded, the id is cached and the request is retried exactly once.
 *
 * Auth is optional and read straight from the environment: the sandbox runs the RPC without
 * credentials, prod sets `TRANSMISSION_USER` **and** `TRANSMISSION_PASS` (the same pair the
 * executor already receives).
 */

/** Budget for a single RPC round trip; the executor has its own, larger, budget. */
import { TransmissionUnavailableError } from './transmission.protocol.js';
import { fetchWithTrace } from '../common/trace-fetch.js';

export const TRANSMISSION_TIMEOUT_MS = 10_000;

interface RpcEnvelope {
  result?: string;
  arguments?: unknown;
}

/**
 * The `Authorization` header, or `null` when the stack runs without credentials. Both halves are
 * required: a user without a password would otherwise send a header Transmission reads as a wrong
 * credential instead of "no auth configured".
 */
const basicAuthorization = (): string | null => {
  const user = process.env['TRANSMISSION_USER'] ?? '';
  const pass = process.env['TRANSMISSION_PASS'] ?? '';
  if (user === '' || pass === '') return null;
  return `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
};

/** One `POST /transmission/rpc` client: the URL, the cached session id and the auth header. */
export class TransmissionRpc {
  /** Cached `X-Transmission-Session-Id`; empty until the first 409. */
  private sessionId = '';
  private readonly authorization: string | null;

  constructor(private readonly url: string) {
    this.authorization = basicAuthorization();
  }

  async call<T>(method: string, args: unknown): Promise<T> {
    const body = JSON.stringify({ method, arguments: args });
    let response = await this.post(body);

    if (response.status === 409) {
      const sessionId = response.headers.get('x-transmission-session-id');
      if (sessionId === null || sessionId.trim() === '') {
        throw new TransmissionUnavailableError(
          'transmission answered HTTP 409 without an X-Transmission-Session-Id header',
        );
      }
      this.sessionId = sessionId.trim();
      response = await this.post(body);
    }

    if (response.status !== 200) {
      throw new TransmissionUnavailableError(
        `transmission answered HTTP ${response.status} for ${method}`,
      );
    }

    let payload: RpcEnvelope;
    try {
      payload = (await response.json()) as RpcEnvelope;
    } catch {
      throw new TransmissionUnavailableError('transmission answered a non-JSON body');
    }

    if (payload.result !== 'success') {
      throw new TransmissionUnavailableError(
        `transmission answered result=${String(payload.result)} for ${method}`,
      );
    }

    return (payload.arguments ?? {}) as T;
  }

  private async post(body: string): Promise<Response> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.sessionId !== '') headers['x-transmission-session-id'] = this.sessionId;
    if (this.authorization !== null) headers['authorization'] = this.authorization;

    try {
      return await fetchWithTrace(this.url, {
        method: 'POST',
        headers,
        body,
        signal: AbortSignal.timeout(TRANSMISSION_TIMEOUT_MS),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new TransmissionUnavailableError(`transmission is unreachable: ${message}`);
    }
  }
}
