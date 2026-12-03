import {
  categoryOf,
  describeViolation,
  diffGraph,
  edgeHonours,
  KEY_LABEL,
  readGraph,
  reasonFor,
  writeGraph,
} from './graph';
import type { KnownProblem, KnownViolation, Problem, ScreenGraph } from './graph';

/**
 * The ratchet that keeps a screen's navigation honest.
 *
 * Three things are contractual and all of them fail loudly:
 *
 * 1. **the graph itself** — every control, its box, every arrow's destination and the canonical
 *    approach path are versioned in `tests/tv-nav/graph/<screen>.json`. A divergence prints the
 *    old and the new reading, never the whole JSON;
 * 2. **the spatial verdict** — every movement is judged by `graph.expectedNext`. A movement that
 *    fails today must be recorded in `knownViolations` with a category and a reason; a *new*
 *    failure fails the run, and a recorded failure that starts passing also fails (the ratchet
 *    only turns in the direction somebody reviewed);
 * 3. **the invariants** — no unrecorded dead end, no focused control outside the viewport, no
 *    horizontal scrollbar, no ping-pong, no freeze. A dead end is a `terminal` entry in the same
 *    file, one per control and key, with the reason it is one.
 *
 * `TV_NAV_UPDATE=1` re-records the file and prints exactly what moved. It never relaxes a
 * tolerance or drops an edge: the tolerance is a constant in the graph, and a removed control
 * still shows up as a removed node in the diff.
 */

export const isUpdating = (): boolean => process.env.TV_NAV_UPDATE === '1';

/** The movement failures of this measurement, in the screen's own words. */
export function violationsOf(graph: ScreenGraph): Array<KnownViolation & { message: string }> {
  return graph.edges
    .filter((edge) => !edgeHonours(edge, graph.nodes))
    .map((edge) => {
      const category = categoryOf(edge, graph.nodes);
      return {
        from: edge.from,
        key: edge.key,
        expected: edge.expectedRegion !== null ? `region:${edge.expectedRegion}` : edge.expected,
        actual: edge.to,
        category,
        reason: reasonFor(category),
        message: describeViolation(graph.route, edge, graph.nodes),
      };
    });
}

/**
 * The "same key twice" invariant: no ping-pong back to the origin, no freeze while a neighbour
 * exists. A clamp at the end of a list is *not* a freeze — the oracle answers `stay` there, and
 * that is what a terminal is.
 */
export function loopProblems(graph: ScreenGraph): Problem[] {
  const problems: Problem[] = [];
  const byPosition = new Map(graph.edges.map((edge) => [`${edge.from}|${edge.key}`, edge]));
  for (const edge of graph.edges) {
    if (edge.to === null) continue;
    const from = graph.nodes.find((node) => node.id === edge.from);
    if (edge.repeat === edge.from) {
      problems.push({
        kind: 'loop',
        key: `${edge.from}|${edge.key}`,
        message: `${graph.route} · "${from?.label ?? edge.from}" → ${KEY_LABEL[edge.key]} twice returned to the point of departure (ping-pong)`,
      });
      continue;
    }
    if (edge.repeat !== edge.to) continue;
    const next = byPosition.get(`${edge.to}|${edge.key}`);
    const reachesSomething =
      next !== undefined && (next.expected !== null || next.expectedRegion !== null);
    if (reachesSomething) {
      problems.push({
        kind: 'loop',
        key: `${edge.from}|${edge.key}`,
        message: `${graph.route} · "${from?.label ?? edge.from}" → ${KEY_LABEL[edge.key]} twice froze on "${graph.nodes.find((node) => node.id === edge.to)?.label ?? edge.to}" although a neighbour exists`,
      });
    }
  }
  return problems;
}

const keyOf = (entry: { from: string; key: string }): string => `${entry.from}|${entry.key}`;

const failure = (title: string, lines: string[], footer: string): Error =>
  new Error([title, ...lines.map((line) => `  ${line}`), '', footer].join('\n'));

/**
 * Asserts one screen's measured graph against the versioned one, or re-records it.
 *
 * `knownViolations` in the measured graph is filled here: the record is the *previous* reason when
 * the same movement still fails the same way, and the oracle's category sentence when it is new.
 */
export function assertScreenGraph(graph: ScreenGraph, problems: Problem[]): void {
  const known = readGraph(graph.screen);
  const current = violationsOf(graph);
  const currentProblems = [...problems, ...loopProblems(graph)];

  graph.knownViolations = current.map((violation) => {
    const previous = known?.knownViolations.find(
      (entry) => entry.from === violation.from && entry.key === violation.key,
    );
    return {
      from: violation.from,
      key: violation.key,
      expected: violation.expected,
      actual: violation.actual,
      category: violation.category,
      reason: previous?.reason ?? violation.reason,
    };
  });

  graph.knownProblems = currentProblems.map((problem) => {
    const previous = known?.knownProblems?.find(
      (entry) => entry.kind === problem.kind && entry.key === problem.key,
    );
    return { kind: problem.kind, key: problem.key, reason: previous?.reason ?? problem.message };
  });

  if (known === null) {
    if (!isUpdating()) {
      throw new Error(
        `${graph.screen}: there is no versioned navigation graph. Record it once, with the screen reviewed:\n  TV_NAV_UPDATE=1 pnpm tv-nav`,
      );
    }
    writeGraph(graph);
    process.stdout.write(
      `tv-nav: recorded ${graph.screen} (${String(graph.nodes.length)} controls, ${String(graph.edges.length)} movements, ${String(graph.knownViolations.length)} known violation(s), ${String(graph.knownProblems.length)} known problem(s))\n`,
    );
    return;
  }

  const diff = diffGraph(known, graph);
  if (isUpdating()) {
    writeGraph(graph);
    process.stdout.write(
      diff.length === 0
        ? `tv-nav: re-recorded ${graph.screen} (no change)\n`
        : `tv-nav: re-recorded ${graph.screen}\n${diff.map((line) => `  ${line}`).join('\n')}\n`,
    );
    return;
  }

  if (diff.length > 0) {
    throw failure(
      `${graph.screen}: the measured navigation diverged (${String(diff.length)} change(s))`,
      diff,
      'If the change is intended, re-record this screen with:\n  TV_NAV_UPDATE=1 pnpm tv-nav --grep ' +
        graph.screen,
    );
  }

  assertProblemsRecorded(graph, currentProblems, known.knownProblems ?? []);
  assertViolationsRecorded(graph, current, known.knownViolations);
}

function assertProblemsRecorded(
  graph: ScreenGraph,
  current: readonly Problem[],
  recorded: readonly KnownProblem[],
): void {
  const recordedByKey = new Map(recorded.map((entry) => [`${entry.kind}|${entry.key}`, entry]));
  const newOnes = current.filter((problem) => !recordedByKey.has(`${problem.kind}|${problem.key}`));
  if (newOnes.length > 0) {
    throw failure(
      `${graph.screen}: ${String(newOnes.length)} navigation invariant(s) are broken`,
      newOnes.map((problem) => problem.message),
      'Record the debt consciously (the owner decides the fix) or repair the screen:\n  TV_NAV_UPDATE=1 pnpm tv-nav --grep ' +
        graph.screen,
    );
  }

  const currentKeys = new Set(current.map((problem) => `${problem.kind}|${problem.key}`));
  const healed = recorded.filter((entry) => !currentKeys.has(`${entry.kind}|${entry.key}`));
  if (healed.length > 0) {
    throw failure(
      `${graph.screen}: ${String(healed.length)} recorded invariant(s) now pass`,
      healed.map((entry) => `${entry.kind}: ${entry.key} — ${entry.reason}`),
      `Re-record with:\n  TV_NAV_UPDATE=1 pnpm tv-nav --grep ${graph.screen}`,
    );
  }
}

function assertViolationsRecorded(
  graph: ScreenGraph,
  current: ReturnType<typeof violationsOf>,
  recorded: readonly KnownViolation[],
): void {
  const recordedByKey = new Map(recorded.map((entry) => [keyOf(entry), entry]));
  const newOnes: string[] = [];

  for (const violation of current) {
    const entry = recordedByKey.get(keyOf(violation));
    if (entry === undefined) {
      newOnes.push(`${violation.message}\n  classe: ${violation.category} — ${violation.reason}`);
      continue;
    }
    if (entry.expected !== violation.expected || entry.actual !== violation.actual) {
      newOnes.push(
        `${violation.message}\n  the recorded violation changed: ${entry.expected ?? 'stay'}/${entry.actual ?? 'stay'} → ${violation.expected ?? 'stay'}/${violation.actual ?? 'stay'}`,
      );
    }
  }

  if (newOnes.length > 0) {
    throw failure(
      `${graph.screen}: ${String(newOnes.length)} movement(s) do not land on the spatial neighbour`,
      newOnes,
      'These are not in the baseline because the screen moved this way now. Fix the screen, or record the debt consciously:\n  TV_NAV_UPDATE=1 pnpm tv-nav --grep ' +
        graph.screen,
    );
  }

  const currentKeys = new Set(current.map(keyOf));
  const healed = recorded.filter((entry) => !currentKeys.has(keyOf(entry)));
  if (healed.length > 0) {
    throw failure(
      `${graph.screen}: ${String(healed.length)} recorded violation(s) now pass`,
      healed.map(
        (entry) =>
          `${entry.from} → ${KEY_LABEL[entry.key]} no longer fails (${entry.reason}) — update the baseline so the fix is pinned`,
      ),
      `Re-record with:\n  TV_NAV_UPDATE=1 pnpm tv-nav --grep ${graph.screen}`,
    );
  }
}
