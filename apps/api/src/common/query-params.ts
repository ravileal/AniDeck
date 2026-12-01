import { BadRequestException } from '@nestjs/common';

/**
 * The two query-string coercions every list route in the api shares.
 *
 * A query value arrives as `string | string[] | undefined`; these helpers accept exactly the
 * spelling the contract documents and turn anything else into a 400 naming the parameter — the
 * caller decides the default (`?? true`, `?? false`, `?? DEFAULT_REFRESH_LIMIT`), because that is
 * the route's policy, not the parser's.
 *
 * They live here, not in a controller, because more than one controller owns the same convention:
 * `series.controller.ts` and `releases.controller.ts` accept the same `season`/`episode` integers and
 * the same `true`/`false` booleans, and a route that got a different answer for `season=0` would be a
 * contract break with no visible cause.
 */

/** Accepts exactly `true`/`false` (the contract's spelling), or `undefined` when absent. */
export const parseOptionalBoolean = (
  name: string,
  raw: string | undefined,
): boolean | undefined => {
  if (raw === undefined || raw === '') return undefined;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new BadRequestException(`${name} must be true or false`);
};

/** Positive integer query parameter, or `undefined` when absent. */
export const parseOptionalInteger = (name: string, raw: string | undefined): number | undefined => {
  if (raw === undefined || raw === '') return undefined;
  if (!/^\d+$/.test(raw)) throw new BadRequestException(`${name} must be a positive integer`);
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new BadRequestException(`${name} must be a positive integer`);
  }
  return parsed;
};
