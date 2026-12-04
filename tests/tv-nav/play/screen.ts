import type { Page } from '@playwright/test';
import type { ArrowKey, Box, NavEdge, NavNode, Problem, ScreenGraph, Terminal } from '../graph';
import { ARROW_KEYS, KEY_LABEL, expectedNext } from '../graph';
import { TOLERANCE } from '../harness';
import { openPlay } from './stream';

/**
 * The player screen's own ruler.
 *
 * `/tv/play` is not built from the app's focus engine: the ring here is the *player library's*
 * (`tvControls()` plus the progress bar), the stops are plain `<button>`s with an `id`, and there
 * are no `data-tv-card` attributes to discover. What is shared with the four screens is the part
 * that matters — the spatial oracle and the ratchet in `../graph.ts`/`../assert.ts`; only the two
 * mechanical halves (what a stop is, how the ring is read) are local, because the attributes are.
 *
 * The stops are the ones the library's own D-pad walks — `state.lastControl` and `tvControls()` name
 * `#pl-back`, `#pl-play`, `#pl-fwd`, `#pl-mute`, the subtitle toggle (absent with no track) and
 * `#pl-cfg`; `tvUp`/`tvDown` add the progress bar `#pl-seek` as a second row. That is the whole
 * ring: the route paints no corner control, because leaving is the remote's Voltar (Escape/461 →
 * the library's `onClose`), so `↑` on the bar is the ring's top and clamps there. The route opens
 * with the ring on `#pl-play` (`useTvRing`), so that is the walk's root, not `#pl-seek`.
 * `#pl-big-play` is painted but no key is routed to it (it is the pointer's target), so it is not a
 * stop and not measured — a node nothing can reach would only be an `unreachable` problem about
 * chrome the remote never owns.
 */

export const SCREEN = 'tv-play-player';
export const ROUTE = '/tv/play';

/** The stops the player's D-pad owns, as painted. */
const FOCUSABLES = '#pl-seek, .pl-controls button';

/** The two rows of the ring: the progress bar and the transport controls. Nothing above the bar. */
const REGIONS = [
  { name: 'seek', selector: '.pl-seek' },
  { name: 'controls', selector: '.pl-controls' },
];

/** The node the screen is measured from — the route's opening focus, with no press needed. */
const START = 'pl-play';
const START_APPROACH: ArrowKey[] = [];

export interface PlaySnapshot {
  /** `id` of the focused stop, or `null` when no stop holds the focus. */
  id: string | null;
  box: Box | null;
  /** `true` when the document is wider than the viewport (horizontal scrollbar). */
  overflows: boolean;
}

/** The stops the ring can own, with the region each one is painted in. */
export async function discover(page: Page): Promise<NavNode[]> {
  return page.evaluate(
    ({
      focusables,
      regions,
    }: {
      focusables: string;
      regions: Array<{ name: string; selector: string }>;
    }) => {
      const regionOf = (element: Element): string => {
        for (const region of regions) {
          if (element.closest(region.selector) !== null) return region.name;
        }
        return 'page';
      };
      const nodes: NavNode[] = [];
      for (const element of document.querySelectorAll(focusables)) {
        const box = element.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) continue;
        const id = element.id;
        if (id === '') continue;
        const label = (element.getAttribute('aria-label') ?? element.textContent ?? '')
          .trim()
          .replace(/\s+/g, ' ');
        nodes.push({
          id,
          label: label.slice(0, 90),
          region: regionOf(element),
          box: {
            x: Math.round(box.x),
            y: Math.round(box.y),
            width: Math.round(box.width),
            height: Math.round(box.height),
          },
        });
      }
      return nodes;
    },
    { focusables: FOCUSABLES, regions: REGIONS },
  );
}

/** The stop that holds the focus right now, resolved the way a viewer sees the ring. */
export async function snapshot(page: Page): Promise<PlaySnapshot> {
  return page.evaluate(() => {
    const active = document.activeElement;
    const element =
      active !== null && (active as HTMLElement).id !== '' ? (active as HTMLElement) : null;
    const box = element === null ? null : element.getBoundingClientRect();
    return {
      id: element === null ? null : element.id,
      box:
        box === null
          ? null
          : {
              x: Math.round(box.x),
              y: Math.round(box.y),
              width: Math.round(box.width),
              height: Math.round(box.height),
            },
      overflows: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  });
}

/** `true` while the library's OSD is painted: its stage has not taken `.is-idle`. */
export async function osdVisible(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const stage = document.querySelector('.pl-stage');
    return stage !== null && !stage.classList.contains('is-idle');
  });
}

/** The player moves the ring synchronously; two frames are enough for the paint to catch up. */
export async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        requestAnimationFrame(() => requestAnimationFrame(() => done()));
      }),
  );
}

export async function press(page: Page, key: ArrowKey): Promise<PlaySnapshot> {
  await page.keyboard.press(key);
  await settle(page);
  return snapshot(page);
}

export interface Scene {
  nodes: Record<string, Box>;
  regions: Record<string, Box>;
}

/** Every stop's box and every region container's box, as painted at this instant. */
export async function captureScene(page: Page): Promise<Scene> {
  return page.evaluate(
    ({
      focusables,
      regions,
    }: {
      focusables: string;
      regions: Array<{ name: string; selector: string }>;
    }) => {
      const boxOf = (element: Element) => {
        const box = element.getBoundingClientRect();
        return {
          x: Math.round(box.x),
          y: Math.round(box.y),
          width: Math.round(box.width),
          height: Math.round(box.height),
        };
      };
      const nodes: Record<string, ReturnType<typeof boxOf>> = {};
      for (const element of document.querySelectorAll(focusables)) {
        if (element.id !== '') nodes[element.id] = boxOf(element);
      }
      const regionBoxes: Record<string, ReturnType<typeof boxOf>> = {};
      for (const region of regions) {
        const element = document.querySelector(region.selector);
        if (element !== null) regionBoxes[region.name] = boxOf(element);
      }
      return { nodes, regions: regionBoxes };
    },
    { focusables: FOCUSABLES, regions: REGIONS },
  );
}

export interface PlayMeasurement {
  graph: ScreenGraph;
  problems: Problem[];
}

/**
 * Walks every stop with all four arrows, one fresh document per (stop, key).
 *
 * The protocol is `harness.measureScreen`'s, for the same reason: the player keeps state between
 * presses, so a measurement taken after an arbitrary walk would pin a history instead of the
 * screen. Each measurement reloads, replays the stop's witness path — the deterministic BFS
 * discovery from the opening focus — verifies the ring is really on it, and only then presses. The
 * second press of the same key is captured too: it is what proves the player does not oscillate and
 * does not freeze on a control that has a neighbour.
 *
 * The player has no remembered depth (one row and one bar), so the witness is re-derived on every
 * run instead of read back from the graph: the opening focus is the root, and a healed arrow that
 * reroutes the walk must still be measured against the same oracle. The graph's `approach` fields
 * record the witnesses this run found, and `diffGraph` fails on any change to them.
 */
export async function measurePlay(page: Page): Promise<PlayMeasurement> {
  const problems: Problem[] = [];

  await openPlay(page);
  const nodes = await discover(page);
  for (const step of START_APPROACH) {
    await page.keyboard.press(step);
    await settle(page);
  }
  const initial = await snapshot(page);
  if (initial.id !== START) {
    throw new Error(
      `${SCREEN}: the opening focus left the ring on "${initial.id ?? 'nothing'}" instead of "${START}"`,
    );
  }
  const byId = new Map(nodes.map((node) => [node.id, node]));

  const paths = new Map<string, ArrowKey[]>([[START, START_APPROACH]]);
  const order: string[] = [START];
  const edges: NavEdge[] = [];

  for (let cursor = 0; cursor < order.length; cursor += 1) {
    const id = order[cursor]!;
    const path = paths.get(id) ?? [];

    for (const key of ARROW_KEYS) {
      await openPlay(page);
      const visits: string[] = [START];
      for (const step of path) {
        await page.keyboard.press(step);
        await settle(page);
        const visited = await snapshot(page);
        if (visited.id !== null) visits.push(visited.id);
      }
      const at = await snapshot(page);
      if (at.id !== id) {
        throw new Error(
          `${SCREEN}: the approach path [${path.join(' ')}] no longer reaches "${byId.get(id)?.label ?? id}" (it reached "${at.id ?? 'nothing'}"). Re-record with TV_NAV_UPDATE=1.`,
        );
      }

      const scene = await captureScene(page);
      const live = nodes.map((node) => ({ ...node, box: scene.nodes[node.id] ?? node.box }));
      const expectation = expectedNext(live, id, key, TOLERANCE, { regionBoxes: scene.regions });
      const expected = expectation.kind === 'node' ? expectation.id : null;
      const expectedRegion = expectation.kind === 'any' ? expectation.region : null;
      const expectedBox =
        expectation.kind === 'node' ? (scene.nodes[expectation.id] ?? null) : null;
      const expectedNode = expectation.kind === 'node' ? byId.get(expectation.id) : undefined;
      const remembered =
        expectedNode !== undefined && expectedNode.region !== byId.get(id)?.region
          ? ([...visits]
              .reverse()
              .find((visited) => byId.get(visited)?.region === expectedNode.region) ?? null)
          : null;

      const first = await press(page, key);
      const second = await press(page, key);
      edges.push({
        from: id,
        key,
        to: first.id === null || first.id === id ? null : first.id,
        inPlace: null,
        repeat: second.id,
        fromBox: scene.nodes[id] ?? byId.get(id)!.box,
        toBox: first.box,
        expected,
        expectedRegion,
        expectedBox,
        remembered,
      });

      checkMovement(id, key, first, problems);

      if (first.id !== null && first.id !== id && !paths.has(first.id)) {
        paths.set(first.id, [...path, key]);
        order.push(first.id);
      }
    }
  }

  const reached = new Set(order);
  for (const node of nodes) {
    if (!reached.has(node.id)) {
      problems.push({
        kind: 'unreachable',
        key: node.id,
        message: `${SCREEN}: "${node.label}" (${node.id}) is painted but no arrow reaches it`,
      });
    }
  }

  const terminals: Terminal[] = edges
    .filter((edge) => edge.to === null)
    .map((edge) => ({
      from: edge.from,
      key: edge.key,
      reason: `no control ${KEY_LABEL[edge.key]} of "${byId.get(edge.from)?.label ?? edge.from}" takes the ring`,
    }));

  const regionOrder = new Map(REGIONS.map((region, index) => [region.name, index]));
  const ordered = [...nodes].sort((a, b) => {
    const region = (regionOrder.get(a.region) ?? 999) - (regionOrder.get(b.region) ?? 999);
    return region !== 0 ? region : a.box.y - b.box.y || a.box.x - b.box.x;
  });
  const position = new Map(ordered.map((node, index) => [node.id, index]));
  const keyOrder = new Map(ARROW_KEYS.map((key, index) => [key, index]));
  const byPosition = (a: { from: string; key: ArrowKey }, b: { from: string; key: ArrowKey }) =>
    (position.get(a.from) ?? 999) - (position.get(b.from) ?? 999) ||
    (keyOrder.get(a.key) ?? 0) - (keyOrder.get(b.key) ?? 0);

  const graph: ScreenGraph = {
    screen: SCREEN,
    route: ROUTE,
    viewport: '1920x1080',
    tolerance: TOLERANCE,
    railFrom: [],
    nodes: ordered.map((node) => ({ ...node, approach: paths.get(node.id) ?? [] })),
    edges: [...edges].sort(byPosition),
    terminals: [...terminals].sort(byPosition),
    knownViolations: [],
    knownProblems: [],
  };

  return { graph, problems };
}

/** The "after every move the focused control is on screen" invariant. */
function checkMovement(
  from: string,
  key: ArrowKey,
  after: PlaySnapshot,
  problems: Problem[],
): void {
  const id = `${from}|${key}`;
  if (after.overflows) {
    problems.push({
      kind: 'overflow',
      key: id,
      message: `${SCREEN}: "${from}" → ${KEY_LABEL[key]} gave the page a horizontal scrollbar`,
    });
  }
  if (after.box === null) return;
  const { x, y, width, height } = after.box;
  const inside = x >= -1 && y >= -1 && x + width <= 1921 && y + height <= 1081;
  if (!inside) {
    problems.push({
      kind: 'viewport',
      key: id,
      message: `${SCREEN}: "${from}" → ${KEY_LABEL[key]} left the focused control outside the viewport [${String(x)}, ${String(y)}, ${String(width)}, ${String(height)}]`,
    });
  }
}
