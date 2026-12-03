import fs from 'node:fs';
import path from 'node:path';

/**
 * The navigation graph of one TV screen, and the spatial rule that judges it.
 *
 * jsdom proves what a key handler *decides*; this file judges what the browser *does*: every
 * movement is a pair of measured boxes, and the destination has to be the neighbour a viewer
 * looking at the screen would expect. The rule is stated here, in numbers, so a failure can say
 * "expected the card to the right" instead of "snapshot mismatch".
 *
 * The oracle has two tiers because the screens have two kinds of movement:
 *
 * 1. **Inside one region** (a line of cards, a column of episodes) the rule is the strict one from
 *    the task: the destination starts beyond the current box in that direction, overlaps it on the
 *    perpendicular axis, and among those candidates it is the closest along the axis.
 * 2. **Between regions** (the wall and the rail, the chips and the episode list, the header and the
 *    wall) the target region must lie in the direction's half-plane, and the landing must be the
 *    member of that region closest to the band the viewer left. That is what "the chips row is to
 *    the left" means when the two rows do not share a y range.
 *
 * Two documented exceptions keep the oracle honest instead of noisy:
 *
 * - the **rail** is a destination sidebar, not a grid: its member is the one the viewer last used
 *   (`useRailHandover`), so a crossing only has to land inside the rail;
 * - an **in-place affordance** (the `Adicionar` button inside a season tile, the `Baixar`/`Excluir`
 *   corners of an episode) is reached without moving the ring, and is recorded as such instead of
 *   being judged as a directional move.
 */

export type ArrowKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

export const ARROW_KEYS: readonly ArrowKey[] = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];

/** The key names the failure message prints, in the viewer's language. */
export const KEY_LABEL: Record<ArrowKey, string> = {
  ArrowLeft: 'esquerda',
  ArrowRight: 'direita',
  ArrowUp: 'cima',
  ArrowDown: 'baixo',
};

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NavNode {
  id: string;
  label: string;
  /** The visual region the control belongs to (a shelf section, the rail, a column). */
  region: string;
  box: Box;
}

export interface NavEdge {
  from: string;
  key: ArrowKey;
  /** The stop the ring moved to, or `null` when it did not move. */
  to: string | null;
  /** The control an in-place press opened (`add:<id>`, `corner:download`), when there is one. */
  inPlace: string | null;
  /** Where the second press of the same key landed (invariant: no ping-pong, no freeze). */
  repeat: string | null;
  /** The two boxes the press was measured between, exactly as the browser reported them. */
  fromBox: Box;
  toBox: Box | null;
  /** What the live layout said the press should reach; `null` means it should have stayed. */
  expected: string | null;
  /** Set instead of `expected` when the screen declares the crossing by region (the rail). */
  expectedRegion: string | null;
  /**
   * The stop of the destination region the viewer last stood on during the approach.
   *
   * The two-column screens return to the depth the viewer left (`useRingState.lastIndex`), which is
   * a declared rule, not a spatial accident: crossing back into the episode list must land on the
   * episode that was focused, and the boxes alone cannot know it. The visit list of the canonical
   * approach path supplies it, and it is accepted alongside the spatial winner.
   */
  remembered: string | null;
  /** The box of the control the press should have reached, for the failure message. */
  expectedBox: Box | null;
}

export interface Terminal {
  from: string;
  key: ArrowKey;
  reason: string;
}

export interface KnownViolation {
  from: string;
  key: ArrowKey;
  expected: string | null;
  actual: string | null;
  category: string;
  reason: string;
}

/** A usability invariant that is broken today, recorded so it cannot change unnoticed. */
export type ProblemKind = 'viewport' | 'overflow' | 'unreachable' | 'loop';

export interface Problem {
  kind: ProblemKind;
  /** Stable identity: `<control>|<key>` for a movement, the control id for reachability. */
  key: string;
  message: string;
}

export interface KnownProblem {
  kind: ProblemKind;
  key: string;
  reason: string;
}

export interface ScreenGraph {
  screen: string;
  route: string;
  viewport: string;
  /** Edge tolerance for direction tests, in CSS pixels. */
  tolerance: number;
  /** Regions whose `←` is allowed to hand the ring over to the rail. */
  railFrom: string[];
  nodes: Array<NavNode & { approach: ArrowKey[] }>;
  edges: NavEdge[];
  terminals: Terminal[];
  knownViolations: KnownViolation[];
  /** Invariant debt: a control outside the viewport, an unreachable control, a keyboard trap. */
  knownProblems: KnownProblem[];
}

export interface RegionBox {
  name: string;
  box: Box;
  nodes: NavNode[];
}

export type Expectation =
  { kind: 'node'; id: string; region: string } | { kind: 'any'; region: string } | { kind: 'stay' };

const isHorizontal = (key: ArrowKey): boolean => key === 'ArrowLeft' || key === 'ArrowRight';
const isForward = (key: ArrowKey): boolean => key === 'ArrowRight' || key === 'ArrowDown';

const start = (box: Box, key: ArrowKey): number => (isHorizontal(key) ? box.x : box.y);
const end = (box: Box, key: ArrowKey): number =>
  isHorizontal(key) ? box.x + box.width : box.y + box.height;
const perpStart = (box: Box, key: ArrowKey): number => (isHorizontal(key) ? box.y : box.x);
const perpEnd = (box: Box, key: ArrowKey): number =>
  isHorizontal(key) ? box.y + box.height : box.x + box.width;
const perpCenter = (box: Box, key: ArrowKey): number =>
  (perpStart(box, key) + perpEnd(box, key)) / 2;

/** How far ahead of the current box a candidate begins: negative means it overlaps. */
export function axisGap(from: Box, to: Box, key: ArrowKey): number {
  return isForward(key) ? start(to, key) - end(from, key) : start(from, key) - end(to, key);
}

/** How much two boxes share on the axis the key does not walk. */
export function perpendicularOverlap(a: Box, b: Box, key: ArrowKey): number {
  return (
    Math.min(perpEnd(a, key), perpEnd(b, key)) - Math.max(perpStart(a, key), perpStart(b, key))
  );
}

/** Spring on the axis the key does not walk, between the two centres (always >= 0). */
export function perpendicularDistance(a: Box, b: Box, key: ArrowKey): number {
  return Math.abs(perpCenter(a, key) - perpCenter(b, key));
}

const centre = (box: Box, key: ArrowKey): number => (start(box, key) + end(box, key)) / 2;

const union = (boxes: readonly Box[]): Box => {
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.width));
  const bottom = Math.max(...boxes.map((box) => box.y + box.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
};

/** The painted regions, each with the union of its controls. */
export function regionsOf(nodes: readonly NavNode[]): RegionBox[] {
  const byName = new Map<string, NavNode[]>();
  for (const node of nodes) {
    const list = byName.get(node.region);
    if (list === undefined) byName.set(node.region, [node]);
    else list.push(node);
  }
  return [...byName.entries()]
    .map(([name, members]) => ({
      name,
      box: union(members.map((node) => node.box)),
      nodes: members,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

interface Scored {
  node: NavNode;
  gap: number;
  perpendicular: number;
}

/**
 * The winner of a candidate list. `axis` compares the distance along the walked axis first (the
 * strict rule inside a region); `band` compares the perpendicular distance first (a crossing into
 * another region must keep the viewer's band, not their index).
 */
const nearest = (candidates: Scored[], primary: 'axis' | 'band'): NavNode =>
  candidates.sort((a, b) =>
    primary === 'axis'
      ? a.gap - b.gap || a.perpendicular - b.perpendicular || a.node.id.localeCompare(b.node.id)
      : a.perpendicular - b.perpendicular || a.gap - b.gap || a.node.id.localeCompare(b.node.id),
  )[0]!.node;

/**
 * How far a crossing may be offset across the key's axis.
 *
 * A region is a neighbour, not a lighthouse: the tab row starts 128 px right of the last poster's
 * box but 1 700 px above it, and expecting `→` to climb there would be an oracle artefact. A
 * crossing may drift sideways by twice the distance it travels plus one control's width — enough
 * for the left column's chips (a few hundred px below the first episode), not for the diagonal
 * across the page.
 */
const CROSSING_SLOP = 480;

const perpendicularGap = (a: Box, b: Box, key: ArrowKey): number =>
  Math.max(
    0,
    Math.max(perpStart(a, key), perpStart(b, key)) - Math.min(perpEnd(a, key), perpEnd(b, key)),
  );

const reachableRegion = (
  from: Box,
  region: RegionBox,
  key: ArrowKey,
  tolerance: number,
): boolean => {
  const gap = axisGap(from, region.box, key);
  if (gap < -tolerance) return false;
  return perpendicularGap(from, region.box, key) <= 2 * Math.max(0, gap) + CROSSING_SLOP;
};

export interface OracleOptions {
  /**
   * The regions whose `←` hands the ring over to the rail (`useRailReturn`, `useSeasonRail`).
   *
   * The rail is navigation chrome on the left edge, not a geometric neighbour of every control:
   * the screens declare where the hand-over happens, and the oracle only expects the rail from
   * those regions. Anywhere else `←` is judged against the content.
   */
  railFrom?: readonly string[];
  /**
   * The painted box of each region's container.
   *
   * The union of a region's controls is not the region: a shelf section with one card is still a
   * full-width band, and using the card's 269 px as the band made `↑` from the library reject the
   * section directly above it. The scene captures the containers; the union is only the fallback.
   */
  regionBoxes?: Readonly<Record<string, Box>>;
}

/**
 * Where a press *should* take the ring, from the measured boxes.
 *
 * See the file header for the two tiers. `rail` is the declared sidebar: a crossing only has to
 * land inside it, because which item it opens is the viewer's own last choice — and it is only a
 * target of a horizontal press (it is the left edge of the screen, never above or below it).
 */
export function expectedNext(
  nodes: readonly NavNode[],
  fromId: string,
  key: ArrowKey,
  tolerance: number,
  options: OracleOptions = {},
): Expectation {
  const from = nodes.find((node) => node.id === fromId);
  if (from === undefined) return { kind: 'stay' };

  const inside = nodes.filter(
    (node) =>
      node.id !== fromId &&
      node.region === from.region &&
      axisGap(from.box, node.box, key) >= -tolerance &&
      perpendicularOverlap(from.box, node.box, key) > 0,
  );
  if (inside.length > 0) {
    const best = nearest(
      inside.map((node) => ({
        node,
        gap: axisGap(from.box, node.box, key),
        perpendicular: perpendicularDistance(from.box, node.box, key),
      })),
      'axis',
    );
    return { kind: 'node', id: best.id, region: best.region };
  }

  const railAllowed = isHorizontal(key) && (options.railFrom ?? []).includes(from.region);
  /*
   * The rail is a vertical list: ↑/↓ walk its items, and at either end the press clamps. It never
   * crosses to the content on a vertical key — that would turn "↓ on Lançamentos" into "jump into
   * the library", which is exactly the kind of move a sidebar must not make. `→` returns to the
   * content, and which shelf section it lands on is the line the viewer left (`useRailReturn`), so
   * only membership in "not the rail" is spatially meaningful. `←` is the screen's left edge: it
   * stays.
   */
  if (from.region === 'rail') {
    if (key !== 'ArrowRight') return { kind: 'stay' };
    return regionsOf(nodes).some((region) => region.name !== 'rail')
      ? { kind: 'any', region: 'content' }
      : { kind: 'stay' };
  }

  const regions = regionsOf(nodes)
    .map((region) => ({ ...region, box: options.regionBoxes?.[region.name] ?? region.box }))
    .filter(
      (region) =>
        region.name !== from.region &&
        reachableRegion(from.box, region, key, tolerance) &&
        (region.name !== 'rail' || railAllowed),
    );
  if (regions.length === 0) return { kind: 'stay' };

  const target = regions.sort(
    (a, b) =>
      axisGap(from.box, a.box, key) - axisGap(from.box, b.box, key) || a.name.localeCompare(b.name),
  )[0]!;

  if (target.name === 'rail') return { kind: 'any', region: target.name };

  const facing = target.nodes.filter((node) =>
    isForward(key)
      ? centre(node.box, key) >= centre(from.box, key) - tolerance
      : centre(node.box, key) <= centre(from.box, key) + tolerance,
  );
  const pool = facing.length > 0 ? facing : target.nodes;
  const overlapping = pool.filter((node) => perpendicularOverlap(from.box, node.box, key) > 0);
  const finalists = overlapping.length > 0 ? overlapping : pool;
  const best = nearest(
    finalists.map((node) => ({
      node,
      gap: axisGap(from.box, node.box, key),
      perpendicular: perpendicularDistance(from.box, node.box, key),
    })),
    'band',
  );
  return { kind: 'node', id: best.id, region: best.region };
}

/** Whether an edge honours the expectation measured with it. */
export function edgeHonours(edge: NavEdge, nodes: readonly NavNode[]): boolean {
  if (edge.expectedRegion !== null) {
    if (edge.to === null) return false;
    const region = nodes.find((node) => node.id === edge.to)?.region;
    return edge.expectedRegion === 'content' ? region !== 'rail' : region === edge.expectedRegion;
  }
  return edge.to === edge.expected || (edge.remembered !== null && edge.to === edge.remembered);
}

/** Which class of spatial problem a failing edge belongs to — the sentence a reviewer reads first. */
export function categoryOf(edge: NavEdge, nodes: readonly NavNode[]): string {
  const from = nodes.find((node) => node.id === edge.from);
  if (from === undefined) return 'unknown';
  if (edge.expectedRegion !== null) {
    return edge.expectedRegion === 'rail' || from.region === 'rail'
      ? 'rail-member'
      : 'wrong-region';
  }
  if (edge.expected === null) return edge.to === null ? 'none' : 'escape';
  if (edge.to === null) return 'dead-end';
  const expected = nodes.find((node) => node.id === edge.expected);
  if (expected !== undefined && expected.region !== from.region) {
    return from.region === 'rail' ? 'rail-member' : 'wrong-region';
  }
  return 'wrong-member';
}

const REASONS: Record<string, string> = {
  escape:
    'the key left the control although no focusable lies in that direction (the press should clamp)',
  'dead-end':
    'no control took the focus although one lies in that direction (the press died on the way)',
  'wrong-region': 'the key crossed into a region that is not the nearest one in that direction',
  'wrong-member':
    'the destination region is right, but the landing is not the member nearest the band the ring left',
  'rail-member': 'the rail is a destination sidebar; only membership is spatially meaningful',
  none: 'the movement is spatially correct',
  unknown: 'unclassified spatial mismatch',
};

export const reasonFor = (category: string): string => REASONS[category] ?? REASONS.unknown!;

/** `tela · de "X" → direita esperava "Y" e foi para "Z"` plus the three boxes, for the log. */
export function describeViolation(
  screen: string,
  edge: NavEdge,
  nodes: readonly NavNode[],
): string {
  const labelOf = (id: string | null): string =>
    id === null ? 'nada (ficou)' : (nodes.find((node) => node.id === id)?.label ?? id);
  const from = nodes.find((node) => node.id === edge.from);
  const expected =
    edge.expectedRegion === 'content'
      ? 'outro item da tela'
      : edge.expectedRegion !== null
        ? `outro item da região "${edge.expectedRegion}"`
        : edge.expected === null
          ? 'nada (ficar)'
          : labelOf(edge.expected);
  const line = `${screen} · de "${from?.label ?? edge.from}" → ${KEY_LABEL[edge.key]} esperava "${expected}" e foi para "${labelOf(edge.to)}"`;
  const boxes = [
    `  atual ${formatBox(edge.fromBox)}`,
    `  esperado ${formatBox(edge.expectedBox)}`,
    `  destino ${formatBox(edge.toBox)}`,
  ].join('\n');
  return `${line}\n${boxes}`;
}

export const formatBox = (box: Box | null | undefined): string =>
  box === undefined || box === null
    ? '—'
    : `[${String(box.x)}, ${String(box.y)}, ${String(box.width)}, ${String(box.height)}]`;

/* -------------------------------------------------------------------------- */
/* versioned graph                                                             */
/* -------------------------------------------------------------------------- */

const GRAPH_DIR = path.join(__dirname, 'graph');

export const graphPathOf = (screen: string): string => path.join(GRAPH_DIR, `${screen}.json`);

export function readGraph(screen: string): ScreenGraph | null {
  const file = graphPathOf(screen);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8')) as ScreenGraph;
}

export function writeGraph(graph: ScreenGraph): void {
  fs.mkdirSync(GRAPH_DIR, { recursive: true });
  fs.writeFileSync(graphPathOf(graph.screen), `${JSON.stringify(graph, null, 2)}\n`);
}

const boxEquals = (a: Box, b: Box): boolean =>
  Math.abs(a.x - b.x) <= 1 &&
  Math.abs(a.y - b.y) <= 1 &&
  Math.abs(a.width - b.width) <= 1 &&
  Math.abs(a.height - b.height) <= 1;

const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && [...a].sort().every((value, index) => value === [...b].sort()[index]);

/**
 * `old → new`, one line per difference. Node boxes are compared at 1 px because the ruler rounds
 * to whole pixels; labels are compared exactly (a renamed control is a copy change, not noise).
 */
export function diffGraph(before: ScreenGraph, after: ScreenGraph): string[] {
  const lines: string[] = [];
  if (before.tolerance !== after.tolerance) {
    lines.push(`tolerance ${String(before.tolerance)} → ${String(after.tolerance)}`);
  }
  if ((before.railFrom ?? []).join(',') !== after.railFrom.join(',')) {
    lines.push(`railFrom [${(before.railFrom ?? []).join(', ')}] → [${after.railFrom.join(', ')}]`);
  }
  const beforeNodes = new Map(before.nodes.map((node) => [node.id, node]));
  const afterNodes = new Map(after.nodes.map((node) => [node.id, node]));
  for (const node of after.nodes) {
    const old = beforeNodes.get(node.id);
    if (old === undefined) {
      lines.push(`node + ${node.id} (${node.label}) ${formatBox(node.box)}`);
      continue;
    }
    if (!boxEquals(old.box, node.box)) {
      lines.push(`node ~ ${node.id} box ${formatBox(old.box)} → ${formatBox(node.box)}`);
    }
    if (old.label !== node.label)
      lines.push(`node ~ ${node.id} label "${old.label}" → "${node.label}"`);
    if (old.region !== node.region)
      lines.push(`node ~ ${node.id} region ${old.region} → ${node.region}`);
    if (old.approach.join(' ') !== node.approach.join(' ')) {
      lines.push(
        `node ~ ${node.id} approach ${old.approach.join(' ')} → ${node.approach.join(' ')}`,
      );
    }
  }
  for (const node of before.nodes) {
    if (!afterNodes.has(node.id)) lines.push(`node - ${node.id} (${node.label})`);
  }

  const beforeEdges = new Map(before.edges.map((edge) => [`${edge.from}|${edge.key}`, edge]));
  const afterEdges = new Map(after.edges.map((edge) => [`${edge.from}|${edge.key}`, edge]));
  for (const edge of after.edges) {
    const key = `${edge.from}|${edge.key}`;
    const old = beforeEdges.get(key);
    if (old === undefined) {
      lines.push(`edge + ${edge.from} → ${KEY_LABEL[edge.key]}: ${edge.to ?? 'ficou'}`);
      continue;
    }
    if (
      old.to !== edge.to ||
      old.inPlace !== edge.inPlace ||
      (old.expected ?? null) !== edge.expected ||
      (old.expectedRegion ?? null) !== edge.expectedRegion ||
      (old.remembered ?? null) !== edge.remembered
    ) {
      const describe = (entry: NavEdge): string => {
        const target =
          entry.expectedRegion != null
            ? `region:${entry.expectedRegion}`
            : (entry.expected ?? 'ficou');
        return `${entry.to ?? 'ficou'}${entry.inPlace === null ? '' : ` (${entry.inPlace})`} / expected ${target}`;
      };
      lines.push(
        `edge ~ ${edge.from} → ${KEY_LABEL[edge.key]}: ${describe(old)} → ${describe(edge)}`,
      );
    }
    if (old.repeat !== edge.repeat) {
      lines.push(
        `edge ~ ${edge.from} → ${KEY_LABEL[edge.key]} (2nd press): ${old.repeat ?? 'ficou'} → ${edge.repeat ?? 'ficou'}`,
      );
    }
  }
  for (const edge of before.edges) {
    if (!afterEdges.has(`${edge.from}|${edge.key}`))
      lines.push(`edge - ${edge.from} → ${KEY_LABEL[edge.key]}`);
  }

  if (
    !sameSet(
      before.terminals.map((t) => `${t.from}|${t.key}`),
      after.terminals.map((t) => `${t.from}|${t.key}`),
    )
  ) {
    const beforeKeys = new Set(before.terminals.map((t) => `${t.from}|${t.key}`));
    const afterKeys = new Set(after.terminals.map((t) => `${t.from}|${t.key}`));
    for (const terminal of after.terminals) {
      if (!beforeKeys.has(`${terminal.from}|${terminal.key}`)) {
        lines.push(`terminal + ${terminal.from} → ${KEY_LABEL[terminal.key]}`);
      }
    }
    for (const terminal of before.terminals) {
      if (!afterKeys.has(`${terminal.from}|${terminal.key}`)) {
        lines.push(`terminal - ${terminal.from} → ${KEY_LABEL[terminal.key]}`);
      }
    }
  }

  const beforeViolations = new Map(before.knownViolations.map((v) => [`${v.from}|${v.key}`, v]));
  const afterViolations = new Map(after.knownViolations.map((v) => [`${v.from}|${v.key}`, v]));
  for (const violation of after.knownViolations) {
    const old = beforeViolations.get(`${violation.from}|${violation.key}`);
    if (old === undefined) {
      lines.push(
        `violation + ${violation.from} → ${KEY_LABEL[violation.key]}: expected ${violation.expected ?? 'stay'} got ${violation.actual ?? 'stay'}`,
      );
    } else if (old.expected !== violation.expected || old.actual !== violation.actual) {
      lines.push(
        `violation ~ ${violation.from} → ${KEY_LABEL[violation.key]}: ${old.expected ?? 'stay'}/${old.actual ?? 'stay'} → ${violation.expected ?? 'stay'}/${violation.actual ?? 'stay'}`,
      );
    }
  }
  for (const violation of before.knownViolations) {
    if (!afterViolations.has(`${violation.from}|${violation.key}`)) {
      lines.push(`violation - ${violation.from} → ${KEY_LABEL[violation.key]} (it now passes)`);
    }
  }

  const beforeProblems = new Map(
    (before.knownProblems ?? []).map((problem) => [`${problem.kind}|${problem.key}`, problem]),
  );
  const afterProblems = new Map(
    after.knownProblems.map((problem) => [`${problem.kind}|${problem.key}`, problem]),
  );
  for (const problem of after.knownProblems) {
    if (!beforeProblems.has(`${problem.kind}|${problem.key}`)) {
      lines.push(`problem + ${problem.kind}: ${problem.key} — ${problem.reason}`);
    }
  }
  for (const problem of beforeProblems.values()) {
    if (!afterProblems.has(`${problem.kind}|${problem.key}`)) {
      lines.push(`problem - ${problem.kind}: ${problem.key} (it is fixed)`);
    }
  }

  return lines;
}
