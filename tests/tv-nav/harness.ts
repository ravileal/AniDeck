import type { Page } from '@playwright/test';
import { stubApi } from '../visual/api-stub';
import { SCREENS } from './screens';
import type { ScreenSpec } from './screens';
import { ARROW_KEYS, expectedNext, KEY_LABEL } from './graph';
import type { ArrowKey, Box, NavEdge, NavNode, Problem, ScreenGraph, Terminal } from './graph';

/**
 * The browser side of the TV navigation contract: open a screen against the recorded fixtures,
 * discover the controls the ring can own, and walk every arrow from every one of them.
 *
 * The protocol is deliberately **one fresh mount per (control, key) pair**. The engine is not
 * stateless — a column remembers the depth it was last at (`useRingState.lastIndex`), a rail
 * remembers the item, the series list opens on the episode the api says was in progress — so a
 * measurement taken after an arbitrary walk would pin the *history* instead of the screen. Each
 * measurement therefore remounts the screen (a document reload on first arrival, an SPA round
 * trip back to the same route after that), replays the control's canonical approach path
 * (discovered by BFS, stored in the baseline), verifies the ring really is on that control, and
 * only then presses.
 *
 * The same document also answers the "same key twice" invariant: the second press is free, and the
 * pair (`to`, `repeat`) is what proves there is no ping-pong and no freeze.
 */

/** 12:00 in São Paulo, the day the fixtures were captured — the same instant the visual contract pins. */
const FIXED_NOW = new Date('2026-12-04T15:00:00.000Z');

/**
 * The viewport is the television's: 1920×1080. The pointer is parked in the top-right corner for
 * the same reason the visual contract does it — Playwright's pointer starts at (0,0), on top of the
 * rail, and an expanded rail reflows the wall before the first measurement.
 */
const VIEWPORT = { width: 1920, height: 1080 };

/**
 * Pages measured in parallel inside `measureScreen`, one per arrow of a control.
 *
 * Each page still opens its own fresh document per measurement; the pool only overlaps the four
 * arrows of one control. Discovery stays sequential in arrow order (see `measureScreen`), so the
 * approach paths and the graph are exactly what the serial walk produced.
 */
const MEASURE_CONCURRENCY = 4;

/** Every transition at its endpoint: the screens scale and slide their focus ring. */
const FREEZE_MOTION = `*, *::before, *::after {
  transition-duration: 0s !important;
  transition-delay: 0s !important;
  animation-duration: 0s !important;
  animation-delay: 0s !important;
  scroll-behavior: auto !important;
}`;

/** Edge tolerance in CSS pixels, shared with the graph and the oracle. */
export const TOLERANCE = 8;

/** The storage prefix `tvFocusMemory` writes under; same clearing `interactions/harness.ts` does. */
const FOCUS_KEY_PREFIX = 'anime-tracker:tv-focus:';

/** Forgets where the ring was, so the returning mount opens on the screen's own first stop. */
async function resetFocusMemory(page: Page): Promise<void> {
  await page.evaluate((prefix: string) => {
    for (const key of Object.keys(window.sessionStorage)) {
      if (key.startsWith(prefix)) window.sessionStorage.removeItem(key);
    }
  }, FOCUS_KEY_PREFIX);
}

/**
 * A fresh mount of the screen this document is already showing, without a fresh document.
 *
 * A `goto` to the URL+hash the page is already on is a hash-only navigation that remounts
 * nothing, so the reset has to leave and come back: SPA-navigate to a sibling screen, wait for
 * its anchor (the paint that proves React committed the detour and unmounted this screen), then
 * SPA-navigate back. `pushState` + `popstate` is the navigation `BrowserRouter` itself listens
 * for — no test-only hook in production code. The player screen is not measured through here
 * (`play/screen.ts` opens its own document), so its module/localStorage state is untouched.
 */
async function remountViaSpa(page: Page, spec: ScreenSpec, target: string): Promise<void> {
  const detour =
    SCREENS.find((screen) => screen.route !== spec.route && screen.route !== '/tv/play') ??
    SCREENS[0]!;
  const navigate = (url: string): Promise<unknown> =>
    page.evaluate((to: string) => {
      window.history.pushState({}, '', to);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, url);

  await resetFocusMemory(page);
  await navigate(detour.route);
  await page.locator(detour.anchor).first().waitFor({ state: 'visible', timeout: 15_000 });
  await resetFocusMemory(page);
  await navigate(target);
  await page.waitForFunction(
    (expected: string) => `${window.location.pathname}${window.location.hash}` === expected,
    target,
  );
}

/** Opens the screen against the stub, waits for its data and the splash, and freezes motion. */
export async function openRoute(page: Page, spec: ScreenSpec): Promise<void> {
  await page.clock.setFixedTime(FIXED_NOW);
  /*
   * `#splash` puts the splash in its `settled` entry (420 ms floor instead of `SPLASH_MIN_MS`).
   * Already on this route, the fresh mount comes from the SPA round trip above; from anywhere
   * else, `goto` loads the document that mounts it.
   */
  const target = `${spec.route}#splash`;
  const current = new URL(page.url());
  if (current.pathname === spec.route) {
    await remountViaSpa(page, spec, target);
  } else {
    await page.goto(target);
  }
  await page.locator(spec.anchor).first().waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector('[data-tv-splash]') === null);
  await page.addStyleTag({ content: FREEZE_MOTION });
  /*
   * `transition-duration: 0s` only stops the *next* transition. The first paint already started the
   * focus ring's scale (1 → 1.04), and catching it at 1.038 vs 1.04 moved a box by 3 px between two
   * runs. Finishing every animation in flight is what "the settled screen" means; an infinite one
   * is cancelled (it is decoration, not layout).
   */
  await page.evaluate(() => {
    for (const animation of document.getAnimations()) {
      try {
        animation.finish();
      } catch {
        animation.cancel();
      }
    }
  });
  await page.mouse.move(VIEWPORT.width - 2, 2);
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        requestAnimationFrame(() => requestAnimationFrame(() => done()));
      }),
  );
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

export interface Snapshot {
  /** The ring's control, or `null` when nothing the screen registered holds the focus. */
  id: string | null;
  box: Box | null;
  /** The in-place control a press opened without moving the ring (`add:…`, `corner:…`). */
  inPlace: string | null;
  /** `true` when the document is wider than the viewport (horizontal scrollbar). */
  overflows: boolean;
}

/**
 * The focused control, resolved the way the engine paints it.
 *
 * `document.activeElement` wins when it is a registered stop: the browser's focus is what a
 * screen reader and `:focus-visible` read. The exception is the TV rail, whose items are real
 * buttons but do not carry `data-focused` (the wall keeps painting its card while the rail owns
 * the key — T66 §1), so the rail is read from the active element too.
 *
 * A season tile in its `Adicionar` state paints `data-focused` on both the poster and the action;
 * the active element is still the poster, which is exactly the ring's stop, so the poster wins.
 */
export async function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(() => {
    const idOf = (element: Element): string | null => {
      const card = element.getAttribute('data-card-id');
      if (card !== null) return card;
      const chip = element.getAttribute('data-chip-id');
      if (chip !== null) return chip;
      const action = element.getAttribute('data-action-id');
      if (action !== null) return `action:${action}`;
      const section = element.getAttribute('data-section-id');
      if (section !== null) return `rail:${section}`;
      if (element.hasAttribute('data-tv-remove-series')) return 'remove-series';
      return null;
    };

    const active = document.activeElement;
    const activeId = active === null ? null : idOf(active);
    const element =
      activeId === null
        ? [...document.querySelectorAll('[data-focused="true"]')].find(
            (node) => idOf(node) !== null,
          )
        : active;
    const id = element === undefined || element === null ? null : idOf(element);
    const box = element === undefined || element === null ? null : element.getBoundingClientRect();

    const add = document.querySelector('[data-tv-season-add][data-focused="true"]');
    const corner = document.querySelector(
      '[data-download-focused="true"], [data-delete-focused="true"], [data-cancel-focused="true"], [data-info-focused="true"]',
    );
    const inPlace =
      add !== null
        ? `add:${add.getAttribute('data-tv-season-add') ?? '?'}`
        : corner !== null
          ? `corner:${corner.hasAttribute('data-download-focused') ? 'download' : corner.hasAttribute('data-delete-focused') ? 'delete' : corner.hasAttribute('data-info-focused') ? 'info' : 'cancel'}`
          : null;

    const overflows = document.documentElement.scrollWidth > window.innerWidth + 1;

    return {
      id,
      box:
        box === null
          ? null
          : {
              x: Math.round(box.x),
              y: Math.round(box.y),
              width: Math.round(box.width),
              height: Math.round(box.height),
            },
      inPlace,
      overflows,
    };
  });
}

/**
 * The controls this screen registers with the ring, with the visual region each one lives in.
 *
 * Regions are resolved by walking up from the control to the innermost declared container; a
 * control outside all of them lands in the `page` region, which makes the oracle treat it as its
 * own band instead of silently comparing it with a shelf.
 */
export async function discoverNodes(page: Page, spec: ScreenSpec): Promise<NavNode[]> {
  return page.evaluate(
    ({
      focusables,
      regions,
    }: {
      focusables: string;
      regions: Array<{ name: string; selector: string }>;
    }) => {
      const idOf = (element: Element): string | null => {
        const card = element.getAttribute('data-card-id');
        if (card !== null) return card;
        const chip = element.getAttribute('data-chip-id');
        if (chip !== null) return chip;
        const action = element.getAttribute('data-action-id');
        if (action !== null) return `action:${action}`;
        const section = element.getAttribute('data-section-id');
        if (section !== null) return `rail:${section}`;
        if (element.hasAttribute('data-tv-remove-series')) return 'remove-series';
        return null;
      };

      const regionOf = (element: Element): string => {
        let cursor: Element | null = element;
        while (cursor !== null) {
          const match = regions.find((region) => cursor?.matches(region.selector) === true);
          if (match !== undefined) return match.name;
          cursor = cursor.parentElement;
        }
        return 'page';
      };

      return [...document.querySelectorAll(focusables)]
        .map((element) => {
          const id = idOf(element);
          if (id === null) return null;
          const box = element.getBoundingClientRect();
          const label = (element.getAttribute('aria-label') ?? element.textContent ?? '')
            .trim()
            .replace(/\s+/g, ' ');
          return {
            id,
            label: label.slice(0, 90),
            region: regionOf(element),
            box: {
              x: Math.round(box.x),
              y: Math.round(box.y),
              width: Math.round(box.width),
              height: Math.round(box.height),
            },
          };
        })
        .filter((node): node is NonNullable<typeof node> => node !== null);
    },
    { focusables: spec.focusables, regions: spec.regions },
  );
}

const FRAME = () =>
  new Promise<void>((done) => {
    requestAnimationFrame(() => done());
  });

/**
 * Waits until the ring has stopped moving.
 *
 * The engine paints the focus in an effect and scrolls the shelf in a second pass, so one frame is
 * not enough; `scroll-behavior: auto` (frozen above) removes the glide, but a scroll applied by a
 * `requestAnimationFrame` still needs the next frame to appear. The signature includes the active
 * element, every painted `data-focused`/`data-subfocus` control, the rail width (it animates
 * 88→264) and every scroller position — the four things that change while a move settles.
 */
export async function settleFocus(page: Page): Promise<void> {
  await page.evaluate(async () => {
    /*
     * The scrollers a TV screen can actually move, by their own CSS (`overflow: auto`):
     * `.tv-home` (the shelf and season pages), `.tv-home-row` (the shelf's sideways row),
     * `.tv-series-list` (the episode list) and `.tv-preview` (AniList) — plus the document's own
     * scrolling element. Scanning every element on the page found the same set, at the cost of
     * walking the whole tree once per animation frame.
     */
    const SCROLLER_SELECTOR = '.tv-home, .tv-home-row, .tv-series-list, .tv-preview';
    const signature = (): string => {
      const active = document.activeElement;
      const painted = [
        ...document.querySelectorAll('[data-focused="true"], [data-subfocus="true"]'),
      ]
        .map((element) => `${element.getAttribute('data-card-id') ?? element.className}`)
        .join(',');
      const seen = new Set<Element>();
      const scrollers = [...document.querySelectorAll(SCROLLER_SELECTOR), document.scrollingElement]
        .filter((element): element is Element => {
          if (element === null || seen.has(element)) return false;
          seen.add(element);
          return element.scrollTop !== 0 || element.scrollLeft !== 0;
        })
        .map((element) => `${String(element.scrollTop)}:${String(element.scrollLeft)}`)
        .join(',');
      const rail = document.querySelector('[data-tv-rail]')?.getBoundingClientRect().width ?? 0;
      return `${String(active?.tagName)}|${String(active?.getAttribute('data-card-id') ?? active?.getAttribute('data-section-id'))}|${painted}|${String(rail)}|${scrollers}`;
    };
    let previous = '';
    let stable = 0;
    for (let index = 0; index < 40; index += 1) {
      await new Promise<void>((done) => {
        requestAnimationFrame(() => done());
      });
      const current = signature();
      if (current === previous) {
        stable += 1;
        if (stable >= 2) return;
      } else {
        stable = 0;
        previous = current;
      }
    }
  });
}

export async function press(page: Page, key: ArrowKey): Promise<Snapshot> {
  await page.keyboard.press(key);
  await settleFocus(page);
  return snapshot(page);
}

export interface Scene {
  nodes: Record<string, Box>;
  regions: Record<string, Box>;
}

/**
 * Every registered control's box and every region container's box, in the document as it stands
 * *right now*.
 *
 * The spatial oracle must judge a press on the picture the viewer is looking at, and that picture
 * scrolls: the episode list centres the focused row, the shelf slides the focused card into view,
 * `/tv/season` scrolls its own page. A box captured when the screen first opened is a different
 * place (the first episode sat 32 px above the viewport in the series screen). So the scene is
 * captured immediately before the press and used for the whole verdict of that edge.
 *
 * The containers matter on their own: a shelf section with a single card still occupies the page's
 * full width, and the oracle has to know that the section above a library column is the section,
 * not the 269 px card.
 */
export async function captureScene(page: Page, spec: ScreenSpec): Promise<Scene> {
  return page.evaluate(
    ({
      focusables,
      regions,
    }: {
      focusables: string;
      regions: Array<{ name: string; selector: string }>;
    }) => {
      const idOf = (element: Element): string | null => {
        const card = element.getAttribute('data-card-id');
        if (card !== null) return card;
        const chip = element.getAttribute('data-chip-id');
        if (chip !== null) return chip;
        const action = element.getAttribute('data-action-id');
        if (action !== null) return `action:${action}`;
        const section = element.getAttribute('data-section-id');
        if (section !== null) return `rail:${section}`;
        if (element.hasAttribute('data-tv-remove-series')) return 'remove-series';
        return null;
      };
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
        const id = idOf(element);
        if (id !== null) nodes[id] = boxOf(element);
      }
      const regionBoxes: Record<string, ReturnType<typeof boxOf>> = {};
      for (const region of regions) {
        const element = document.querySelector(region.selector);
        if (element !== null) regionBoxes[region.name] = boxOf(element);
      }
      return { nodes, regions: regionBoxes };
    },
    { focusables: spec.focusables, regions: spec.regions },
  );
}

/** Installs the one stub and the frozen clock the whole measurement runs on. */
export async function prepare(page: Page): Promise<void> {
  await stubApi(page);
  await page.clock.setFixedTime(FIXED_NOW);
}

export interface ScreenMeasurement {
  graph: ScreenGraph;
  /** Invariant failures (a focused control outside the viewport, an unreachable control). */
  problems: Problem[];
}

interface EdgeOutcome {
  edge: NavEdge;
  first: Snapshot;
  problems: Problem[];
}

/**
 * One (control, key) measurement on its own page: fresh document, replayed approach path, scene
 * captured immediately before the press, then the press twice. Runs on a pooled page; it owns no
 * shared state, so the four arrows of a control may run at once.
 */
async function measureEdge(
  page: Page,
  spec: ScreenSpec,
  id: string,
  key: ArrowKey,
  path: readonly ArrowKey[],
  initial: string,
  nodes: readonly NavNode[],
  byId: ReadonlyMap<string, NavNode>,
): Promise<EdgeOutcome> {
  const problems: Problem[] = [];
  await openRoute(page, spec);
  const visits: string[] = [initial];
  for (const step of path) {
    await page.keyboard.press(step);
    await settleFocus(page);
    const visited = await snapshot(page);
    if (visited.id !== null) visits.push(visited.id);
  }
  const at = await snapshot(page);
  if (at.id !== id) {
    throw new Error(
      `${spec.name}: the approach path [${path.join(' ')}] no longer reaches "${byId.get(id)?.label ?? id}" (it reached "${at.id ?? 'nothing'}"). The screen changed shape; re-record with TV_NAV_UPDATE=1 and review the new path.`,
    );
  }

  const scene = await captureScene(page, spec);
  const live = nodes.map((node) => ({ ...node, box: scene.nodes[node.id] ?? node.box }));
  const expectation = expectedNext(live, id, key, TOLERANCE, {
    railFrom: spec.railFrom,
    regionBoxes: scene.regions,
  });
  const expected = expectation.kind === 'node' ? expectation.id : null;
  const expectedRegion = expectation.kind === 'any' ? expectation.region : null;
  const expectedBox = expectation.kind === 'node' ? (scene.nodes[expectation.id] ?? null) : null;
  const expectedNode = expectation.kind === 'node' ? byId.get(expectation.id) : undefined;
  const remembered =
    expectedNode !== undefined && expectedNode.region !== byId.get(id)?.region
      ? ([...visits]
          .reverse()
          .find((visited) => byId.get(visited)?.region === expectedNode.region) ?? null)
      : null;

  const first = await press(page, key);
  const second = await press(page, key);
  const edge: NavEdge = {
    from: id,
    key,
    to: first.id === null || first.id === id ? null : first.id,
    inPlace: first.inPlace,
    repeat: second.id,
    fromBox: scene.nodes[id] ?? byId.get(id)!.box,
    toBox: first.box,
    expected,
    expectedRegion,
    expectedBox,
    remembered,
  };

  checkMovement(spec, byId, id, key, first, problems);
  return { edge, first, problems };
}

/**
 * Walks every control with every arrow, discovering approach paths on the way.
 *
 * The BFS starts at the screen's initial focus. When a press reaches a control that was not seen
 * before, the path that reached it is stored; every later measurement replays that path from a
 * fresh document. The committed graph carries the paths, so a later run does not depend on the
 * order the walk happened to take — and a layout change that breaks a path fails as a path, with
 * the control named, instead of silently measuring a different stop.
 */
export async function measureScreen(
  page: Page,
  spec: ScreenSpec,
  known?: ScreenGraph | null,
): Promise<ScreenMeasurement> {
  /*
   * Verification replays the committed approach path: the history a measurement is taken from is
   * part of the contract, and a layout change that breaks a path must fail as a path (with the
   * control named) instead of silently measuring a different route. Re-recording is the opposite
   * job — it must discover the new paths — so `TV_NAV_UPDATE=1` ignores the stored ones and lets
   * the BFS below find them again.
   */
  const stored = new Map<string, ArrowKey[]>(
    process.env.TV_NAV_UPDATE === '1'
      ? []
      : (known?.nodes ?? []).map((node) => [node.id, node.approach]),
  );
  const problems: Problem[] = [];

  await openRoute(page, spec);
  const nodes = await discoverNodes(page, spec);
  const initial = await snapshot(page);
  if (initial.id === null)
    throw new Error(`${spec.name}: the screen opened with no focused control`);
  const byId = new Map(nodes.map((node) => [node.id, node]));

  const paths = new Map<string, ArrowKey[]>([[initial.id, stored.get(initial.id) ?? []]]);
  const order: string[] = [initial.id];
  const edges: NavEdge[] = [];

  const initialId = initial.id;
  const pool: Page[] = [page];
  try {
    while (pool.length < MEASURE_CONCURRENCY) {
      const extra = await page.context().newPage();
      await prepare(extra);
      pool.push(extra);
    }

    /*
     * The four arrows of one control run in parallel, one pooled page each; the batch settles
     * before the next control, and results are claimed in arrow order — discovery, approach paths
     * and problem order are the serial walk's, only the waiting moved.
     */
    for (let cursor = 0; cursor < order.length; cursor += 1) {
      const id = order[cursor]!;
      const path = paths.get(id) ?? [];

      for (let start = 0; start < ARROW_KEYS.length; start += pool.length) {
        const batchKeys = ARROW_KEYS.slice(start, start + pool.length);
        const settled = await Promise.allSettled(
          batchKeys.map((key, index) =>
            measureEdge(pool[index]!, spec, id, key, path, initialId, nodes, byId),
          ),
        );
        for (const [index, result] of settled.entries()) {
          if (result.status === 'rejected') throw result.reason;
          const { edge, first, problems: edgeProblems } = result.value;
          edges.push(edge);
          problems.push(...edgeProblems);
          if (first.id !== null && first.id !== id && !paths.has(first.id)) {
            paths.set(first.id, [...path, batchKeys[index]!]);
            order.push(first.id);
          }
        }
      }
    }
  } finally {
    await Promise.all(pool.slice(1).map((extra) => extra.close().catch(() => undefined)));
  }

  const reached = new Set(order);
  for (const node of nodes) {
    if (!reached.has(node.id)) {
      problems.push({
        kind: 'unreachable',
        key: node.id,
        message: `${spec.name}: "${node.label}" (${node.id}) is painted but no arrow reaches it`,
      });
    }
  }

  const terminals: Terminal[] = edges
    .filter((edge) => edge.to === null && edge.inPlace === null)
    .map((edge) => ({
      from: edge.from,
      key: edge.key,
      reason: `no control ${KEY_LABEL[edge.key]} of "${byId.get(edge.from)?.label ?? edge.from}" takes the ring`,
    }));

  /*
   * Reading order, not discovery order: the JSON is reviewed by a person, and a graph that follows
   * the screen (region by region, top to bottom, left to right) diff's readably. The BFS still owns
   * the *approach paths* — it discovered them once and they are stored per node.
   */
  const regionOrder = new Map(spec.regions.map((region, index) => [region.name, index]));
  const ordered = [...nodes].sort((a, b) => {
    const region = (regionOrder.get(a.region) ?? 999) - (regionOrder.get(b.region) ?? 999);
    return region !== 0
      ? region
      : a.box.y - b.box.y || a.box.x - b.box.x || a.id.localeCompare(b.id);
  });
  const position = new Map(ordered.map((node, index) => [node.id, index]));
  const keyOrder = new Map(ARROW_KEYS.map((key, index) => [key, index]));
  const orderedEdges = [...edges].sort(
    (a, b) =>
      (position.get(a.from) ?? 999) - (position.get(b.from) ?? 999) ||
      (keyOrder.get(a.key) ?? 0) - (keyOrder.get(b.key) ?? 0),
  );
  const orderedTerminals = [...terminals].sort(
    (a, b) =>
      (position.get(a.from) ?? 999) - (position.get(b.from) ?? 999) ||
      (keyOrder.get(a.key) ?? 0) - (keyOrder.get(b.key) ?? 0),
  );

  const graph: ScreenGraph = {
    screen: spec.name,
    route: spec.route,
    viewport: `${String(VIEWPORT.width)}x${String(VIEWPORT.height)}`,
    tolerance: TOLERANCE,
    railFrom: [...spec.railFrom],
    nodes: ordered.map((node) => ({ ...node, approach: paths.get(node.id) ?? [] })),
    edges: orderedEdges,
    terminals: orderedTerminals,
    knownViolations: [],
    knownProblems: [],
  };

  return { graph, problems };
}

/** The "after every move the focused control is on screen" invariant. */
function checkMovement(
  spec: ScreenSpec,
  byId: ReadonlyMap<string, NavNode>,
  from: string,
  key: ArrowKey,
  after: Snapshot,
  problems: Problem[],
): void {
  const label = byId.get(from)?.label ?? from;
  const id = `${from}|${key}`;
  if (after.overflows) {
    problems.push({
      kind: 'overflow',
      key: id,
      message: `${spec.name}: "${label}" → ${KEY_LABEL[key]} gave the page a horizontal scrollbar`,
    });
  }
  if (after.box === null) return;
  const { x, y, width, height } = after.box;
  const inside =
    x >= -1 && y >= -1 && x + width <= VIEWPORT.width + 1 && y + height <= VIEWPORT.height + 1;
  if (!inside) {
    problems.push({
      kind: 'viewport',
      key: id,
      message: `${spec.name}: "${label}" → ${KEY_LABEL[key]} left the focused control outside the viewport [${String(x)}, ${String(y)}, ${String(width)}, ${String(height)}]`,
    });
  }
}
