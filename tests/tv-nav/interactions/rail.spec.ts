import { test } from '@playwright/test';
import { prepare } from '../harness';
import { SCREENS } from '../screens';
import { ratchet } from './graph';
import { measureRailGraph, openingFocus } from './measure';

/**
 * The rail has to be reachable, on every screen that paints it.
 *
 * This is an assertion, not an observation: for each rail destination — Biblioteca and Lançamentos,
 * the whole of the rail since T62 — there must be *some* sequence of arrow presses, starting from the
 * control the screen opens on, that leaves the ring on it. Anything else is a painted dead end: the
 * viewer can see the item, aim at it, and never land.
 *
 * The candidate sequences come from the arrow graph (which the arrow suite re-derives and compares
 * on every run), and each one is replayed live before it counts. An item with no sequence is
 * recorded as `unreachable`; a screen that does not paint the rail at all is recorded as `absent`,
 * which is a different and worse defect — the way around the app is missing, not merely unreachable.
 *
 * The recorded state of this commit is in `graph/rail-<screen>.json`: none of the four screens
 * reaches both items today, for three different reasons. They are the known violations, and the
 * ratchet fails if any of them changes.
 */

test.use({ viewport: { width: 1920, height: 1080 } });

for (const spec of SCREENS) {
  test(`${spec.name} (${spec.route}): cada item da rail é alcançável por setas`, async ({
    page,
  }) => {
    test.setTimeout(300_000);
    await prepare(page);
    const initial = await openingFocus(page, spec);
    const graph = await measureRailGraph(page, spec, initial);
    ratchet(`rail-${spec.name}`, graph);

    const reachable = graph.items.filter((item) => item.reachable).length;
    process.stdout.write(
      `tv-interact: ${spec.name} — rail ${graph.painted ? 'painted' : 'ABSENT'}, ${String(reachable)}/${String(graph.items.length)} items reachable\n`,
    );
    for (const violation of graph.knownViolations) {
      process.stdout.write(`  ${violation.id}: ${violation.kind} — ${violation.reason}\n`);
    }
  });
}
