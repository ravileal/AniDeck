import fs from 'node:fs';
import path from 'node:path';
import type { Measurement } from './measure';

/**
 * The versioned baseline, and the ratchet that guards it.
 *
 * The baseline is the contract: `{ "<route>@<viewport>": measurement }`, committed, so a change in
 * a screen's geometry shows up as a reviewable diff instead of a surprise in production. Nothing
 * here is written by hand — `VISUAL_UPDATE=1 pnpm visual` re-records and prints exactly what moved.
 *
 * The ratchet is deliberately strict where the product is: a column count, the gap, or a horizontal
 * overflow is an exact match, and a landmark box is compared at the pixel it was rounded to. A
 * tolerance on a box is how a "small" 6 px growth in a card becomes permanent.
 *
 * Re-recording is scoped to the key that diverged: `VISUAL_UPDATE=1` rewrites that one entry and
 * leaves every other screen pinned, so updating one baseline cannot silently bless a regression
 * somewhere else.
 */

const BASELINE_PATH = path.join(__dirname, 'baseline.json');

export type Baseline = Record<string, Measurement>;

/** `true` when this run is re-recording instead of asserting. */
export const isRecording = (): boolean => process.env.VISUAL_UPDATE === '1';

export const keyOf = (route: string, viewport: string): string => `${route}@${viewport}`;

function readBaseline(): Baseline {
  if (!fs.existsSync(BASELINE_PATH)) return {};
  return JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8')) as Baseline;
}

/** A `Measurement` as `path → scalar`, so two measurements can be compared key by key. */
function flatten(value: unknown, prefix: string, out: Map<string, string | number>): void {
  if (Array.isArray(value)) {
    for (const entry of value) out.set(`${prefix}[${String(entry)}]`, 'present');
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) flatten(child, `${prefix}.${key}`, out);
    return;
  }
  out.set(prefix, value === null ? 'none' : String(value));
}

const flatOf = (measurement: Measurement): Map<string, string | number> => {
  const out = new Map<string, string | number>();
  flatten(measurement, '', out);
  return out;
};

const MAX_REPORTED_DIFFERENCES = 25;

/**
 * `caminho: esperado vs medido`, one line per difference, sorted so two runs read the same.
 *
 * An absent key is named as such instead of printing `undefined`, and the list is capped: the
 * failure that reports fifty lines is a failure nobody reads. `total` still counts every
 * difference, so the header does not claim the report is complete when it is not.
 */
export interface Difference {
  lines: string[];
  total: number;
}

export function describeDifference(expected: Measurement, measured: Measurement): Difference {
  const before = flatOf(expected);
  const after = flatOf(measured);
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
  const lines: string[] = [];

  for (const path of paths) {
    const want = before.get(path);
    const got = after.get(path);
    if (want === got) continue;
    if (want === undefined) lines.push(`${path}: expected absent vs measured ${String(got)}`);
    else if (got === undefined) lines.push(`${path}: expected ${String(want)} vs measured absent`);
    else lines.push(`${path}: expected ${String(want)} vs measured ${String(got)}`);
  }

  const total = lines.length;
  if (total > MAX_REPORTED_DIFFERENCES) {
    const hidden = total - MAX_REPORTED_DIFFERENCES;
    return {
      lines: [...lines.slice(0, MAX_REPORTED_DIFFERENCES), `… and ${hidden} more difference(s)`],
      total,
    };
  }
  return { lines, total };
}

const failure = (key: string, viewport: string, difference: Difference): Error =>
  new Error(
    [
      `visual contract diverged for ${key} (${difference.total} difference(s))`,
      ...difference.lines.map((line) => `  ${line}`),
      '',
      'If the change is intended, re-record this screen with:',
      `  VISUAL_UPDATE=1 pnpm visual --project ${viewport}`,
    ].join('\n'),
  );

/**
 * Compares one measurement with its baseline, or records it.
 *
 * A key with no baseline is a failure, never a silent first run: a baseline that is created by
 * running the suite is a baseline that pins whatever the broken branch happens to paint.
 */
export function assertBaseline(route: string, viewport: string, measured: Measurement): void {
  const key = keyOf(route, viewport);
  const baseline = readBaseline();
  const expected = baseline[key];

  if (expected === undefined) {
    if (!isRecording()) {
      throw new Error(
        [
          `visual contract has no baseline for ${key}`,
          '',
          'Record it once, with the state reviewed:',
          '  VISUAL_UPDATE=1 pnpm visual',
        ].join('\n'),
      );
    }
    baseline[key] = measured;
    fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(baseline, null, 2)}\n`);
    process.stdout.write(`visual: recorded ${key} (${Object.keys(baseline).length} key(s))\n`);
    return;
  }

  const difference = describeDifference(expected, measured);
  if (!isRecording()) {
    if (difference.total > 0) throw failure(key, viewport, difference);
    return;
  }

  baseline[key] = measured;
  fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(baseline, null, 2)}\n`);
  process.stdout.write(
    difference.total === 0
      ? `visual: re-recorded ${key} (no change)\n`
      : `visual: re-recorded ${key}\n${difference.lines.map((line) => `  ${line}`).join('\n')}\n`,
  );
}
