import { test } from '@playwright/test';
import { assertScreenGraph, isUpdating } from './assert';
import { readGraph } from './graph';
import { measureScreen, openRoute, prepare, snapshot } from './harness';
import { SCREENS } from './screens';

/**
 * The arrow keys of the TV, measured in the browser the viewer actually uses.
 *
 * Every screen is walked from every control with all four arrows, in a fresh document per
 * measurement, against the recorded API fixtures. The graph of what happened is compared with
 * `tests/tv-nav/graph/<screen>.json` and judged by the spatial oracle in `graph.ts`.
 *
 * Run it with `pnpm tv-nav`; re-record deliberately with `TV_NAV_UPDATE=1 pnpm tv-nav`. The suite
 * is opt-in in the gate (`VISUAL=1`), because it needs Chromium and a dev server.
 */

for (const spec of SCREENS) {
  test(`${spec.name} (${spec.route}) lands every arrow on the spatial neighbour`, async ({
    page,
  }) => {
    test.setTimeout(900_000);
    await prepare(page);

    await openRoute(page, spec);
    const firstOpening = await snapshot(page);
    await openRoute(page, spec);
    const secondOpening = await snapshot(page);
    if (firstOpening.id === null || firstOpening.id !== secondOpening.id) {
      throw new Error(
        `${spec.route}: the initial focus is not deterministic (${firstOpening.id ?? 'nothing'} vs ${secondOpening.id ?? 'nothing'})`,
      );
    }

    const known = readGraph(spec.name);
    const { graph, problems } = await measureScreen(page, spec, known);
    assertScreenGraph(graph, problems);

    const inPlace = graph.edges.filter((edge) => edge.inPlace !== null).length;
    process.stdout.write(
      `tv-nav: ${spec.name} — ${String(graph.nodes.length)} controls, ${String(graph.edges.length)} movements (${String(inPlace)} in-place affordances), ${String(graph.terminals.length)} terminals, ${String(graph.knownViolations.length)} known violation(s)\n`,
    );

    if (isUpdating()) return;
    if (graph.knownViolations.length > 0) {
      process.stdout.write(
        `tv-nav: ${spec.name} known violations:\n${graph.knownViolations
          .map(
            (violation) =>
              `  ${violation.from} → ${violation.key}: ${violation.category} — ${violation.reason}`,
          )
          .join('\n')}\n`,
      );
    }
  });
}
