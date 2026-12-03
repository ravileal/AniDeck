import { test } from '@playwright/test';
import { prepare } from '../harness';
import { SCREENS } from '../screens';
import { ratchet } from './graph';
import { measureEnter } from './measure';
import { FIXED_NOW } from './now';

/**
 * OK, on every control the ring can own, on every TV screen.
 *
 * One fresh document per control: the arrow contract's approach path is replayed, the ring is
 * verified to be standing on the control, OK is pressed, and the effect is read as data — the route,
 * the api write, the active mark, the armed corner, the tile that became owned. The effect each
 * control *promised* comes from its own id (`library:series:2` opens series 2, `tab:next` re-reads
 * the next cour), so a press that lands somewhere plausible but wrong fails.
 *
 * The record is versioned in `graph/enter-<screen>.json`; `TV_NAV_UPDATE=1` re-records it and prints
 * what moved. The cost is one reload per control: 17 + 25 + 27 + 3 for the four screens.
 */

test.use({ viewport: { width: 1920, height: 1080 } });

for (const spec of SCREENS) {
  test(`${spec.name} (${spec.route}): OK em cada controle faz o que aquele controle promete`, async ({
    page,
  }) => {
    test.setTimeout(900_000);
    await prepare(page);

    const graph = await measureEnter(page, spec, FIXED_NOW);
    ratchet(`enter-${spec.name}`, graph);

    const violations = graph.activations.filter((entry) => entry.verdict !== 'ok');
    process.stdout.write(
      `tv-interact: ${spec.name} — ${String(graph.activations.length)} controls, ${String(graph.activations.length - violations.length)} honoured OK, ${String(violations.length)} violation(s)\n`,
    );
    for (const violation of violations) {
      process.stdout.write(
        `  ${violation.id} (${violation.expected}): ${violation.verdict} — ${violation.missing.join(', ') || 'nada aconteceu'}\n`,
      );
    }
  });
}
