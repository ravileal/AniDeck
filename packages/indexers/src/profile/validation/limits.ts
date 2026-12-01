/**
 * Numeric limits and identifier shapes of a profile body. One place, because the same bounds judge
 * a value rule, a seeder tier and a weight: the screen must never accept a number the scorer would
 * mis-read, and the weight scale floor is `-100` on purpose (T13.8).
 */

export const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const CATEGORY_RE = /^\d+_\d+$/;
export const MIN_WEIGHT = -100;
export const MAX_WEIGHT = 100;
export const MAX_SEEDERS = 100_000;
export const MAX_CATEGORIES = 10;
export const MAX_SETS = 12;

export function isInteger(value: number): boolean {
  return Number.isInteger(value);
}
