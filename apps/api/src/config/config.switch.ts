import { readText } from './env.js';
import type { ConfigEnv } from './env.js';

/** One `0`/`1` switch of the env table: its name, nothing else. */
export interface SwitchSpec {
  readonly key: string;
}

/**
 * A boolean switch, read like the rest of the table: `1` (or absent) is on, `0` is off, and
 * anything else is one entry in `ConfigError.problems` instead of a silent `false`.
 *
 * Every switch in the table has the same shape and the same sentence, so the reader lives here
 * rather than being repeated — and the default is `1` on purpose: a knob an operator never sets
 * must keep the behaviour the stack ships, and only writing `0` turns a feature off.
 */
export const readSwitch = (env: ConfigEnv, problems: string[], spec: SwitchSpec): string => {
  const raw = readText(env, spec.key, '1');
  if (raw !== '0' && raw !== '1') {
    problems.push(`${spec.key} must be 0 or 1 (got "${raw}")`);
  }
  return raw;
};
