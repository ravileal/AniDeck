/**
 * Validation of the `values` slice of a profile body: the ordered attribute sets, their seeder
 * tiers and the Nyaa category list.
 *
 * Every set keeps its own error path (`values:sets:<id>:…`) and one entry is validated even when a
 * previous one failed, so a bad body reports every problem at once instead of one per request.
 */

import type { AttributeSet, AttributeSource, SeederTierRule } from '../../values.js';
import { cleanList } from '../assembly.js';
import { validateAttributeValues } from './attribute-values.js';
import {
  CATEGORY_RE,
  ID_RE,
  MAX_CATEGORIES,
  MAX_SEEDERS,
  MAX_SETS,
  MIN_WEIGHT,
  MAX_WEIGHT,
  isInteger,
} from './limits.js';

/** The ids and prefixes already claimed by earlier sets. */
interface SetRegistry {
  readonly ids: Set<string>;
  readonly prefixes: Set<string>;
}

/** Validate the `values.sets` array of a profile body. */
export function validateAttributeSets(
  input: unknown,
  errors: string[],
): AttributeSet[] | undefined {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) {
    errors.push('values:sets:expected_array');
    return undefined;
  }
  if (input.length === 0) {
    errors.push('values:sets:empty');
    return [];
  }
  if (input.length > MAX_SETS) errors.push('values:sets:too_many');

  const registry: SetRegistry = { ids: new Set<string>(), prefixes: new Set<string>() };
  const sets: AttributeSet[] = [];
  for (const entry of input) {
    const set = validateSet(entry, registry, errors);
    if (set !== undefined) sets.push(set);
  }
  return sets;
}

function validateSet(
  entry: unknown,
  registry: SetRegistry,
  errors: string[],
): AttributeSet | undefined {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    errors.push('values:sets:invalid_set');
    return undefined;
  }
  const record = entry as Record<string, unknown>;
  const rawId = record['id'];
  if (typeof rawId !== 'string' || !ID_RE.test(rawId)) {
    errors.push(`values:sets:${String(rawId)}:invalid_id`);
    return undefined;
  }
  if (registry.ids.has(rawId)) {
    errors.push(`values:sets:${rawId}:duplicate_id`);
    return undefined;
  }
  registry.ids.add(rawId);
  return readSetBody(record, rawId, registry, errors);
}

/** Read the label, prefix, source and values of a set whose id is already accepted. */
function readSetBody(
  record: Record<string, unknown>,
  id: string,
  registry: SetRegistry,
  errors: string[],
): AttributeSet | undefined {
  const path = `values:sets:${id}`;
  const label = readSetLabel(record, id, path, errors);
  const keyPrefix = readKeyPrefix(record, id, registry, errors);
  const source = readSource(record, path, errors);

  if (record['values'] === undefined) {
    errors.push(`${path}:empty`);
    return undefined;
  }
  const values = validateAttributeValues(id, record['values'], errors, source);
  if (values === undefined) return undefined;
  return {
    id,
    label,
    ...(keyPrefix === undefined ? {} : { keyPrefix }),
    ...(source === 'title' ? {} : { source }),
    values,
  };
}

function readSetLabel(
  record: Record<string, unknown>,
  id: string,
  path: string,
  errors: string[],
): string {
  const rawLabel = record['label'];
  if (typeof rawLabel !== 'string' || rawLabel.trim() === '') {
    errors.push(`${path}:expected_label`);
    return id;
  }
  return rawLabel.trim();
}

/** The weight-key prefix, registered even when absent (the id is the effective prefix). */
function readKeyPrefix(
  record: Record<string, unknown>,
  id: string,
  registry: SetRegistry,
  errors: string[],
): string | undefined {
  const path = `values:sets:${id}`;
  const rawPrefix = record['keyPrefix'];
  let keyPrefix: string | undefined;
  if (rawPrefix !== undefined) {
    if (typeof rawPrefix !== 'string' || !ID_RE.test(rawPrefix)) {
      errors.push(`${path}:invalid_prefix:${String(rawPrefix)}`);
    } else {
      keyPrefix = rawPrefix;
    }
  }
  const effectivePrefix = keyPrefix ?? id;
  if (registry.prefixes.has(effectivePrefix)) {
    errors.push(`${path}:duplicate_prefix:${effectivePrefix}`);
  }
  registry.prefixes.add(effectivePrefix);
  return keyPrefix;
}

/** `source` decides the dialect the values are validated in (T14.1). Absent keeps `title`. */
function readSource(
  record: Record<string, unknown>,
  path: string,
  errors: string[],
): AttributeSource {
  const rawSource = record['source'];
  if (rawSource === undefined) return 'title';
  if (rawSource !== 'title' && rawSource !== 'description') {
    errors.push(`${path}:invalid_source:${String(rawSource)}`);
    return 'title';
  }
  return rawSource;
}

/** Validate the `values.seederTiers` array of a profile body. */
export function validateSeederTiers(
  input: unknown,
  errors: string[],
): SeederTierRule[] | undefined {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) {
    errors.push('values:seederTiers:expected_array');
    return undefined;
  }

  const tiers: SeederTierRule[] = [];
  const seen = new Set<number>();
  for (const entry of input) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      errors.push('values:seederTiers:invalid_rule');
      continue;
    }
    tiers.push(validateSeederTier(entry as Record<string, unknown>, seen, errors));
  }
  return tiers;
}

function validateSeederTier(
  record: Record<string, unknown>,
  seen: Set<number>,
  errors: string[],
): SeederTierRule {
  const rawMin = record['minSeeders'];
  const minLabel = String(rawMin);
  const pushed = new Set<string>();
  const push = (code: string): void => {
    if (pushed.has(code)) return;
    pushed.add(code);
    errors.push(code);
  };

  const minSeeders = readMinSeeders(rawMin, minLabel, seen, push);
  const weight = readTierWeight(record['weight'], minLabel, push);
  const maxSeeders = readMaxSeeders(record['maxSeeders'], rawMin, minLabel, push);
  return maxSeeders === undefined ? { minSeeders, weight } : { minSeeders, maxSeeders, weight };
}

function readMinSeeders(
  rawMin: unknown,
  minLabel: string,
  seen: Set<number>,
  push: (code: string) => void,
): number {
  if (typeof rawMin !== 'number' || !isInteger(rawMin)) {
    push(`values:seederTiers:${minLabel}:expected_integer`);
    return 0;
  }
  if (rawMin < 1 || rawMin > MAX_SEEDERS) {
    push(`values:seederTiers:${minLabel}:out_of_range`);
    return 0;
  }
  if (seen.has(rawMin)) push(`values:seederTiers:duplicate_min:${rawMin}`);
  seen.add(rawMin);
  return rawMin;
}

function readTierWeight(
  rawWeight: unknown,
  minLabel: string,
  push: (code: string) => void,
): number {
  if (typeof rawWeight !== 'number' || !isInteger(rawWeight)) {
    push(`values:seederTiers:${minLabel}:expected_integer`);
    return 0;
  }
  if (rawWeight < MIN_WEIGHT || rawWeight > MAX_WEIGHT) {
    push(`values:seederTiers:${minLabel}:out_of_range`);
    return 0;
  }
  return rawWeight;
}

/**
 * A band may be open-ended (`maxSeeders` absent = "and above"); a closed one must contain its own
 * minimum, so the screen can never save `50–10`.
 */
function readMaxSeeders(
  rawMax: unknown,
  rawMin: unknown,
  minLabel: string,
  push: (code: string) => void,
): number | undefined {
  if (rawMax === undefined || rawMax === null) return undefined;
  const max = checkedMaxSeeders(rawMax, minLabel, push);
  if (max === undefined) return undefined;
  if (typeof rawMin === 'number' && isInteger(rawMin) && max < rawMin) {
    push(`values:seederTiers:${minLabel}:max_below_min`);
    return undefined;
  }
  return max;
}

/** The upper bound on its own: a positive integer inside `1..MAX_SEEDERS`. */
function checkedMaxSeeders(
  rawMax: unknown,
  minLabel: string,
  push: (code: string) => void,
): number | undefined {
  if (typeof rawMax !== 'number' || !isInteger(rawMax)) {
    push(`values:seederTiers:${minLabel}:max_expected_integer`);
    return undefined;
  }
  if (rawMax < 1 || rawMax > MAX_SEEDERS) {
    push(`values:seederTiers:${minLabel}:max_out_of_range`);
    return undefined;
  }
  return rawMax;
}

/** Validate the Nyaa `categories` list of a profile body. */
export function validateCategories(input: unknown, errors: string[]): string[] | undefined {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) {
    errors.push('categories:expected_array');
    return undefined;
  }
  const categories: string[] = [];
  for (const entry of input) {
    if (typeof entry !== 'string' || !CATEGORY_RE.test(entry.trim())) {
      errors.push(`categories:invalid:${String(entry)}`);
      continue;
    }
    categories.push(entry.trim());
  }
  if (input.length > MAX_CATEGORIES) errors.push('categories:too_many');
  return cleanList(categories);
}
