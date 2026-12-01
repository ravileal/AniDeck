import { HubCommandError } from './hub-command.port.js';
import type { HubCommandResult } from './hub-command.port.js';

/**
 * The hub's documented `POST /run` 200 body, mapped to the port's shape (T28.3).
 *
 * Split out of `hub-command.client.ts` so each field has one small check instead of one long
 * boolean chain: a missing/mistyped field is a broken contract and must not become a silently
 * defaulted exit code, because the watchdog would then read it as "the probe answered" — the false
 * confidence this task exists to remove. The checks run in the contract's field order (`ok`,
 * `exit_code`, `timed_out`, `ms`, `stdout`), so the error a broken body produces is the same one it
 * produced before the split.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A 200 that does not honour the documented envelope. */
const broken = (reason: string): never => {
  throw new HubCommandError(200, reason);
};

const requireBoolean = (body: Record<string, unknown>, key: string, reason: string): boolean => {
  const value = body[key];
  return typeof value === 'boolean' ? value : broken(reason);
};

const requireFiniteNumber = (
  body: Record<string, unknown>,
  key: string,
  reason: string,
): number => {
  const value = body[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : broken(reason);
};

const requireString = (body: Record<string, unknown>, key: string, reason: string): string => {
  const value = body[key];
  return typeof value === 'string' ? value : broken(reason);
};

/** `exit_code` is nullable exactly once: a killed command answers `null`, never a missing field. */
const requireExitCode = (body: Record<string, unknown>): number | null => {
  const value = body['exit_code'];
  return value === null
    ? null
    : requireFiniteNumber(body, 'exit_code', 'missing numeric exit_code');
};

export const toHubCommandResult = (payload: unknown): HubCommandResult => {
  if (!isRecord(payload)) return broken('response is not a JSON object');

  return {
    ok: requireBoolean(payload, 'ok', 'missing boolean ok'),
    exitCode: requireExitCode(payload),
    timedOut: requireBoolean(payload, 'timed_out', 'missing boolean timed_out'),
    ms: requireFiniteNumber(payload, 'ms', 'missing numeric ms'),
    stdout: requireString(payload, 'stdout', 'missing string stdout'),
    result: payload['result'] ?? null,
  };
};
