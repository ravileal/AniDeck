import fs from 'node:fs';
import path from 'node:path';
import type { ArrowKey } from '../graph';

/**
 * The interaction graph of one TV screen, versioned like the arrow graph next door.
 *
 * The arrow contract answers "where does the ring go". This one answers "what does OK do, and what
 * does back give back": one record per control, the effect the control *promises* (stated from its
 * own id, see `expect.ts`), the effect that actually happened, and the verdict.
 *
 * The files live under `graph/` beside this module, one per screen plus `journeys.json`, and are
 * written by exactly one thing — `ratchet()` — which is also the only thing that says no:
 *
 * - a file that does not exist fails the run with the command that records it;
 * - a measurement that differs from the file fails with the *lines that differ*, never the whole
 *   JSON, because a diff is what a reviewer reads;
 * - `TV_NAV_UPDATE=1` re-records and prints the same lines, so accepting a change is one reviewed
 *   command instead of a hand edit.
 *
 * The diff is generic (it walks whatever the file holds), which is the property that keeps the
 * ratchet honest: a field nobody remembered to compare would be a hole in the contract, and a
 * hand-written comparison is exactly where such a hole appears.
 */

export type Verdict = 'ok' | 'violation' | 'unreachable';

/** What one control did, reduced to the facts worth pinning. */
export interface ActivationRecord {
  route: string;
  requests: string[];
  marks: string[];
  focus: string | null;
  armed: string[];
  owned: string[];
  /** The failure dialog on screen after the press (`data-dialog-id`), or `null`. */
  dialog: string | null;
  /** Where the rail's section item left the scroller, measured against its own scroll padding. */
  scroll: { top: number; padding: number; atPadding: boolean } | null;
}

export interface Activation {
  /** The control's id: a ring stop (`library:series:2`), or an in-place action (`add:191656`). */
  id: string;
  /** `node` is a stop of the ring; `inPlace` is the action a press of → steps into. */
  kind: 'node' | 'inPlace';
  label: string;
  /** The arrow presses that reach the control from the screen's opening focus. */
  approach: ArrowKey[];
  /** For an in-place control: the key that steps into it from `approach`'s landing. */
  enter: ArrowKey | null;
  /** The effect the control promises, in the viewer's words. */
  expected: string;
  /** The same effect as facts (`route:…`, `request:…`, `mark:…`, `none`). */
  facts: string[];
  /** A declared gap between the promise and what can be judged (the fixtures' limits). */
  note: string | null;
  outcome: ActivationRecord | null;
  verdict: Verdict;
  /** The facts that did not happen; empty unless the verdict is not `ok`. */
  missing: string[];
}

export interface RailItemState {
  id: string;
  reachable: boolean;
  /** The arrow sequence that reaches it from the opening focus; empty when nothing does. */
  path: ArrowKey[];
}

export interface RailState {
  /** `true` when the screen paints `[data-tv-rail]` at all. */
  painted: boolean;
  items: RailItemState[];
}

export interface KnownViolation {
  /** The control (or rail item) the violation is about. */
  id: string;
  kind: 'effect' | 'unreachable' | 'absent';
  reason: string;
}

/** One screen's OK contract: every control, the effect it promised, and what happened. */
export interface EnterGraph {
  screen: string;
  route: string;
  viewport: string;
  /** The control the screen opens on, read live — the root of every approach path. */
  initial: string;
  activations: Activation[];
  /** The effects that did not happen, and the controls nothing reaches. */
  knownViolations: KnownViolation[];
}

/** One screen's rail contract: is it painted, and does an arrow sequence reach each item. */
export interface RailGraph {
  screen: string;
  route: string;
  viewport: string;
  /** The control the screen opens on — the root the reachability walk starts from. */
  initial: string;
  painted: boolean;
  items: RailItemState[];
  knownViolations: KnownViolation[];
}

export interface JourneyStep {
  /** What was done: `open`, `walk …`, `Enter`, `Escape`, `461`, `type …`. */
  action: string;
  route: string;
  focus: string | null;
  painted: string[];
  /** What the journey promised for this step. A trailing `*` makes `expectFocus` a prefix. */
  expectRoute: string;
  expectFocus: string | null;
  verdict: Verdict;
  /** Anything the step had to say beyond route and focus (a result count, a heading). */
  note: string | null;
}

export interface Journey {
  name: string;
  /** Why the journey exists, in the owner's words. */
  intent: string;
  steps: JourneyStep[];
}

export interface Journeys {
  viewport: string;
  journeys: Journey[];
}

const GRAPH_DIR = path.join(__dirname, 'graph');

export const isUpdating = (): boolean => process.env.TV_NAV_UPDATE === '1';

export const graphPathOf = (name: string): string => path.join(GRAPH_DIR, `${name}.json`);

export function readVersioned<T>(name: string): T | null {
  const file = graphPathOf(name);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

export function writeVersioned(name: string, value: unknown): void {
  fs.mkdirSync(GRAPH_DIR, { recursive: true });
  fs.writeFileSync(graphPathOf(name), `${JSON.stringify(value, null, 2)}\n`);
}

const IDENTITY_KEYS = ['id', 'action', 'name'] as const;

/** The label a list entry answers to in a diff: its own id when it has one, else its index. */
function labelOf(value: unknown, index: number): string {
  if (value !== null && typeof value === 'object') {
    for (const key of IDENTITY_KEYS) {
      const candidate = (value as Record<string, unknown>)[key];
      if (typeof candidate === 'string' && candidate !== '') return candidate;
    }
  }
  return `[${String(index)}]`;
}

const format = (value: unknown): string =>
  typeof value === 'string'
    ? JSON.stringify(value)
    : value === undefined
      ? 'absent'
      : JSON.stringify(value);

/**
 * `old → new`, one line per difference, with the path that names it.
 *
 * Arrays are compared by identity when their entries carry one (`id`, `action`, `name`), because an
 * activation that disappeared must read as "removed", never as every later index shifting by one.
 */
export function diffValue(before: unknown, after: unknown, at = ''): string[] {
  if (before === undefined && after === undefined) return [];
  if (before === undefined) return [`+ ${at || 'root'} ${format(after)}`];
  if (after === undefined) return [`- ${at || 'root'} ${format(before)}`];

  if (Array.isArray(before) && Array.isArray(after)) {
    const lines: string[] = [];
    const beforeIds = new Map(before.map((entry, index) => [labelOf(entry, index), entry]));
    const afterIds = new Map(after.map((entry, index) => [labelOf(entry, index), entry]));
    for (const [label, entry] of afterIds) {
      const old = beforeIds.get(label);
      const child = at === '' ? label : `${at}.${label}`;
      if (old === undefined) lines.push(`+ ${child} ${format(entry)}`);
      else lines.push(...diffValue(old, entry, child));
    }
    for (const [label] of beforeIds) {
      if (!afterIds.has(label)) lines.push(`- ${at === '' ? label : `${at}.${label}`}`);
    }
    return lines;
  }

  if (
    before !== null &&
    after !== null &&
    typeof before === 'object' &&
    typeof after === 'object'
  ) {
    const lines: string[] = [];
    const old = before as Record<string, unknown>;
    const next = after as Record<string, unknown>;
    for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
      const child = at === '' ? key : `${at}.${key}`;
      lines.push(...diffValue(old[key], next[key], child));
    }
    return lines;
  }

  if (JSON.stringify(before) !== JSON.stringify(after)) {
    return [`~ ${at || 'root'} ${format(before)} → ${format(after)}`];
  }
  return [];
}

/**
 * Compares one measured file with the versioned one, or re-records it.
 *
 * Returns the diff lines (printed by the caller when a re-record happens) so a spec can also say
 * how many controls and violations the screen carries.
 */
export function ratchet(
  name: string,
  value: unknown,
  hint = 'TV_NAV_UPDATE=1 pnpm tv-nav',
): { diff: string[]; recorded: boolean } {
  const known = readVersioned<unknown>(name);
  if (known === null) {
    if (!isUpdating()) {
      throw new Error(
        `${name}: there is no versioned interaction graph. Record it once, with the screen reviewed:\n  ${hint}`,
      );
    }
    writeVersioned(name, value);
    process.stdout.write(`tv-interact: recorded ${name}\n`);
    return { diff: [], recorded: true };
  }

  const diff = diffValue(known, value);
  if (isUpdating()) {
    writeVersioned(name, value);
    process.stdout.write(
      diff.length === 0
        ? `tv-interact: re-recorded ${name} (no change)\n`
        : `tv-interact: re-recorded ${name}\n${diff.map((line) => `  ${line}`).join('\n')}\n`,
    );
    return { diff, recorded: true };
  }

  if (diff.length > 0) {
    throw new Error(
      [
        `${name}: the measured interaction diverged (${String(diff.length)} change(s))`,
        ...diff.map((line) => `  ${line}`),
        '',
        `If the change is intended, re-record it and review the diff:\n  ${hint}`,
      ].join('\n'),
    );
  }

  return { diff, recorded: false };
}
