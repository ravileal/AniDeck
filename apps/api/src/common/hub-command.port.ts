/**
 * Synchronous hub command port (T28.3).
 *
 * The event-hub gained `POST /run` (T28.1): a caller asks for one command of the executor's
 * `/scripts` directory, a disposable container runs it, and the caller receives its exit code and
 * stdout in the same request. The watchdog is the first consumer — it asks `torrent-health` for the
 * peer health of a download — but the port stays generic so a future synchronous probe needs no
 * second HTTP adapter.
 *
 * `HubCommandResult` is the camelCase api-side view of the hub's snake_case answer. It deliberately
 * keeps `result` as `unknown`: only the feature that knows the command's JSON contract may validate
 * it (`toTorrentHealth` for `torrent-health`). `ok` is the hub's own `exit_code == 0`; a command
 * that answers a verdict with `missing` still exits 0, because the verdict is about the torrent,
 * not about the probe.
 */

/** DI token; inject with `@Inject(HUB_COMMAND_PORT)`. */
export const HUB_COMMAND_PORT = 'ANIME_TRACKER_HUB_COMMAND_PORT';

export interface HubCommandInput {
  /** Command name in the executor's `/scripts` directory, e.g. `torrent-health`. */
  command: string;
  /** Serialised as `EVENT_HUB_EVENT` by the hub; any JSON object. */
  event: object;
  /** Budget of the whole `/run` call; the hub clamps it against its own maximum. */
  timeoutMs: number;
}

export interface HubCommandResult {
  /** `exit_code === 0`; false when the command failed or was killed. */
  ok: boolean;
  /** The command's exit code, `null` when the container had to be killed. */
  exitCode: number | null;
  timedOut: boolean;
  /** Wall-clock duration the hub measured. */
  ms: number;
  /** Full stdout, untruncated. */
  stdout: string;
  /** `stdout` parsed as JSON by the hub, or `null` when it was not JSON. Never repaired here. */
  result: unknown;
}

export interface HubCommandPort {
  /**
   * Runs one command synchronously. Throws `HubCommandError` for a hub problem (non-2xx,
   * unreachable, timeout at the HTTP layer, malformed answer); callers that must not fail a request
   * or an interval catch it and degrade.
   */
  run(input: HubCommandInput): Promise<HubCommandResult>;
}

/** Typed failure of the `/run` call; `status` is `null` when the request never got a response. */
export class HubCommandError extends Error {
  readonly status: number | null;
  readonly reason: string;

  constructor(status: number | null, reason: string) {
    super(`hub run failed${status === null ? '' : ` (HTTP ${status})`}: ${reason}`);
    this.name = 'HubCommandError';
    this.status = status;
    this.reason = reason;
  }
}
