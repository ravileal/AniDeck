import type { Page } from '@playwright/test';
import { readGraph } from '../graph';
import type { ArrowKey, ScreenGraph } from '../graph';
import { prepare, settleFocus, snapshot } from '../harness';
import type { ScreenSpec } from '../screens';
import { expectedFor, judge } from './expect';
import type { Before, CardFacts, Expectation } from './expect';
import type {
  Activation,
  ActivationRecord,
  EnterGraph,
  KnownViolation,
  RailGraph,
  RailItemState,
} from './graph';
import { openFresh, walk } from './harness';
import { observeActivation, readState } from './observe';
import type { Outcome } from './observe';

/**
 * The measurements behind the interaction contract, in one place so the specs stay one paragraph
 * each.
 *
 * The set of controls is not re-discovered here: the arrow suite already enumerates every stop the
 * ring registers (with the approach path that reaches it), and an in-place affordance is recorded
 * there as the press that steps into it. This module reads that graph and treats it as the *map* —
 * the arrow suite proves the map matches the screen on every run, so a stale path fails there first
 * and fails here as a broken replay, with the control named.
 *
 * Two controls are not in the map and have to be asked for by name:
 *
 * - the two rail destinations (`rail:library`, `rail:season`) are buttons in the rail, painted by the
 *   shell for every screen that mounts it;
 * - on the detail screens the rail is not painted at all — that is the reachability violation, and it
 *   is measured, not skipped.
 */

/** The rail's destinations: navigation only, and the whole of it (T62 §2). */
export const RAIL_ITEMS: readonly string[] = ['rail:library', 'rail:season'];

/**
 * Pages measured in parallel inside `measureEnter`, one per activation.
 *
 * Each page still opens its own fresh document per activation and replays that activation's whole
 * approach path; the pool only overlaps independent activations, and results are claimed back in
 * the original (sorted) source order.
 */
const ENTER_CONCURRENCY = 4;

/** The words the in-place corners carry, in the viewer's language. */
const CORNER_LABEL: Record<string, string> = {
  'corner:delete': 'Excluir',
  'corner:download': 'Baixar',
  'corner:cancel': 'Cancelar',
  'corner:info': 'Informação',
};

/** Every control a press of OK can land on, with the arrows that reach it. */
export interface Source {
  id: string;
  kind: 'node' | 'inPlace';
  label: string;
  approach: ArrowKey[];
  /** The key that steps into an in-place control, after `approach`. */
  enter: ArrowKey | null;
  /**
   * The ring stop the control is reached through: the control itself for a node, the episode row for
   * a corner, `null` for an action inside a tile (its approach already ends on the tile).
   */
  root: string | null;
}

export function sourcesOf(graph: ScreenGraph): Source[] {
  const sources: Source[] = graph.nodes.map((node) => ({
    id: node.id,
    kind: 'node',
    label: node.label,
    approach: node.approach,
    enter: null,
    root: node.id,
  }));
  for (const edge of graph.edges) {
    if (edge.inPlace === null) continue;
    const rowLabel = graph.nodes.find((node) => node.id === edge.from)?.label ?? edge.from;
    const id = edge.inPlace.startsWith('add:') ? edge.inPlace : `${edge.inPlace}:${edge.from}`;
    const label = edge.inPlace.startsWith('add:')
      ? `Adicionar de "${rowLabel}"`
      : `${CORNER_LABEL[edge.inPlace] ?? edge.inPlace} de "${rowLabel}"`;
    sources.push({
      id,
      kind: 'inPlace',
      label,
      approach: graph.nodes.find((node) => node.id === edge.from)?.approach ?? [],
      enter: edge.key,
      root: edge.inPlace.startsWith('add:') ? null : edge.from,
    });
  }
  /*
   * Nothing is dropped here. A control with no approach path is either the screen's opening focus
   * (the root of every path) or a stop nothing reaches — and the second one is a violation the file
   * has to carry, not a row the walk quietly leaves out.
   */
  return sources;
}

/** The facts of the card under the ring that decide what OK means for an episode. */
async function cardFacts(page: Page): Promise<CardFacts | null> {
  return page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    const card = element?.closest('[data-card-id]');
    if (card === null || card === undefined) return null;
    return {
      playable: card.getAttribute('data-playable') === 'true',
      // C5/T87 took the `data-tv-soon` sentence off the pixel; the resolved state is the same fact.
      soon: card.getAttribute('data-episode-state') === 'upcoming',
      state: card.getAttribute('data-episode-state'),
    };
  });
}

/**
 * One control, one fresh document: the approach path is replayed, the ring is verified to be on the
 * control, and only then is OK pressed.
 *
 * The verification is the part that makes the number trustworthy — a path that no longer reaches the
 * control fails here, as a path, instead of measuring a neighbour under the target's name.
 */
async function measureActivation(
  page: Page,
  spec: ScreenSpec,
  source: Source,
  seriesId: number | null,
  now: Date,
): Promise<Activation> {
  await openFresh(page, spec);
  const landed = await walk(page, source.approach);
  if (source.enter !== null) {
    await page.keyboard.press(source.enter);
    await settleFocus(page);
    const inside = await snapshot(page);
    if (inside.inPlace === null) {
      throw new Error(
        `${spec.name}: ${String(source.enter)} from "${source.id}" no longer steps into an in-place action (the ring stayed on "${inside.id ?? 'nothing'}")`,
      );
    }
  } else if (landed.id !== source.id) {
    throw new Error(
      `${spec.name}: the approach path [${source.approach.join(' ')}] no longer reaches "${source.id}" (it reached "${landed.id ?? 'nothing'}")`,
    );
  }

  const state = await readState(page);
  const before: Before = {
    route: state.route,
    marks: state.marks,
    subtitle: state.subtitle,
    card: await cardFacts(page),
  };
  const expectation: Expectation = expectedFor(spec.name, source.id, before, seriesId, now);
  const outcome: Outcome = await observeActivation(page, () => page.keyboard.press('Enter'), {
    scrollTarget: source.id === 'rail:library' ? '#tv-section-library' : null,
  });
  const verdict = judge(expectation, outcome, before);

  const record: ActivationRecord = {
    route: outcome.route,
    requests: outcome.requests,
    marks: outcome.marks,
    focus: outcome.focus,
    armed: outcome.armed,
    owned: outcome.owned,
    dialog: outcome.dialog,
    scroll:
      outcome.scroll === null
        ? null
        : {
            top: outcome.scroll.top,
            padding: outcome.scroll.padding,
            atPadding: outcome.scroll.atPadding,
          },
  };
  return {
    id: source.id,
    kind: source.kind,
    label: source.label,
    approach: source.approach,
    enter: source.enter,
    expected: expectation.sentence,
    facts: expectation.facts,
    note: expectation.note ?? null,
    outcome: record,
    verdict: verdict.ok ? 'ok' : 'violation',
    missing: verdict.missing,
  };
}

/**
 * Whether any arrow sequence from the screen's opening focus reaches each rail item.
 *
 * The candidate sequences come from the arrow graph — the file the arrow suite re-derives and
 * compares on every run — and each one is then replayed **live** in a fresh document: a path that
 * does not really reach the item fails here, and an item with no path at all is the violation. The
 * detail screens do not paint the rail, so for them the answer is not "unreachable" but "absent",
 * which is a worse defect and is recorded as its own kind.
 */
export async function measureRail(
  page: Page,
  spec: ScreenSpec,
  graph: ScreenGraph,
  initial: string,
): Promise<{ rail: RailItemState[]; painted: boolean }> {
  const painted = await page.evaluate(
    () => document.querySelectorAll('[data-tv-rail], [data-tv-sidebar]').length > 0,
  );
  if (!painted) {
    return { painted: false, rail: RAIL_ITEMS.map((id) => ({ id, reachable: false, path: [] })) };
  }

  const paths = shortestPaths(graph, initial);
  const rail: RailItemState[] = [];
  for (const id of RAIL_ITEMS) {
    const path = paths.get(id) ?? null;
    if (path === null) {
      rail.push({ id, reachable: false, path: [] });
      continue;
    }
    await openFresh(page, spec);
    const landed = await walk(page, path);
    rail.push({ id, reachable: landed.id === id, path });
  }
  return { painted: true, rail };
}

/** BFS over the measured arrow edges: `id` → the presses that reach it from `initial`. */
export function shortestPaths(graph: ScreenGraph, initial: string): Map<string, ArrowKey[]> {
  const adjacency = new Map<string, Array<{ to: string; key: ArrowKey }>>();
  for (const edge of graph.edges) {
    if (edge.to === null) continue;
    const list = adjacency.get(edge.from) ?? [];
    list.push({ to: edge.to, key: edge.key });
    adjacency.set(edge.from, list);
  }
  const paths = new Map<string, ArrowKey[]>([[initial, []]]);
  const queue = [initial];
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const from = queue[cursor]!;
    for (const step of adjacency.get(from) ?? []) {
      if (paths.has(step.to)) continue;
      paths.set(step.to, [...(paths.get(from) ?? []), step.key]);
      queue.push(step.to);
    }
  }
  return paths;
}

/** The opening focus of a fresh document — the root every path in the graph starts from. */
export async function openingFocus(page: Page, spec: ScreenSpec): Promise<string> {
  await openFresh(page, spec);
  const opening = await snapshot(page);
  if (opening.id === null)
    throw new Error(`${spec.name}: the screen opened with no focused control`);
  return opening.id;
}

/** The whole screen's OK contract, one fresh document per control. */
export async function measureEnter(page: Page, spec: ScreenSpec, now: Date): Promise<EnterGraph> {
  const graph = readGraph(spec.name);
  if (graph === null) {
    throw new Error(
      `${spec.name}: there is no arrow graph to take the controls from. Record it first:\n  TV_NAV_UPDATE=1 pnpm tv-nav --grep ${spec.name}`,
    );
  }

  const initial = await openingFocus(page, spec);

  const seriesId = /\/series\/(\d+)/.exec(spec.route)?.[1];
  const seriesNumber = seriesId === undefined ? null : Number(seriesId);
  const sources = sourcesOf(graph).sort((left, right) => left.id.localeCompare(right.id));

  /*
   * Results are claimed back by their index in `sources`, so the graph keeps the serial order
   * (sorted by id) even though activations overlap. An unreachable source needs no measurement:
   * its record is filled in place and never enters the pool.
   */
  const activations: Activation[] = new Array<Activation>(sources.length);
  const jobs: Array<{ index: number; source: Source }> = [];
  for (const [index, source] of sources.entries()) {
    const rooted = source.root === null || source.approach.length > 0 || source.root === initial;
    if (!rooted) {
      activations[index] = {
        id: source.id,
        kind: source.kind,
        label: source.label,
        approach: [],
        enter: source.enter,
        expected: 'o controle é alcançado por alguma sequência de setas',
        facts: [],
        note: 'nenhuma seta chega neste controle: não há como pressionar OK nele',
        outcome: null,
        verdict: 'unreachable',
        missing: [],
      };
      continue;
    }
    jobs.push({ index, source });
  }

  const pool: Page[] = [page];
  try {
    while (pool.length < ENTER_CONCURRENCY && pool.length < jobs.length) {
      const extra = await page.context().newPage();
      await prepare(extra);
      pool.push(extra);
    }

    for (let start = 0; start < jobs.length; start += pool.length) {
      const batch = jobs.slice(start, start + pool.length);
      const settled = await Promise.allSettled(
        batch.map((job, index) =>
          measureActivation(pool[index]!, spec, job.source, seriesNumber, now),
        ),
      );
      for (const [index, result] of settled.entries()) {
        if (result.status === 'rejected') throw result.reason;
        activations[batch[index]!.index] = result.value;
      }
    }
  } finally {
    await Promise.all(pool.slice(1).map((extra) => extra.close().catch(() => undefined)));
  }

  const knownViolations: KnownViolation[] = [];
  for (const activation of activations) {
    if (activation.verdict === 'ok') continue;
    knownViolations.push({
      id: activation.id,
      kind: activation.verdict === 'unreachable' ? 'unreachable' : 'effect',
      reason:
        activation.verdict === 'unreachable'
          ? `"${activation.label}" é pintado mas nenhuma sequência de setas chega nele`
          : `"${activation.label}" prometeu ${activation.facts.join(' + ')} e não aconteceu — ${activation.expected}`,
    });
  }
  return {
    screen: spec.name,
    route: spec.route,
    viewport: '1920x1080',
    initial,
    activations,
    knownViolations,
  };
}

/** The screen's rail contract: painted or not, and reachable item by item. */
export async function measureRailGraph(
  page: Page,
  spec: ScreenSpec,
  initial: string,
): Promise<RailGraph> {
  const graph = readGraph(spec.name);
  if (graph === null) {
    throw new Error(`${spec.name}: there is no arrow graph to walk the rail's reachability from.`);
  }
  const rail = await measureRail(page, spec, graph, initial);
  const knownViolations: KnownViolation[] = rail.rail
    .filter((item) => !item.reachable)
    .map((item) => ({
      id: item.id,
      kind: rail.painted ? 'unreachable' : 'absent',
      reason: rail.painted
        ? 'a rail é pintada mas nenhuma sequência de setas a partir do foco inicial chega neste item'
        : 'a rail não é pintada nesta rota: nenhuma seta pode chegar nela',
    }));
  return {
    screen: spec.name,
    route: spec.route,
    viewport: '1920x1080',
    initial,
    painted: rail.painted,
    items: rail.rail,
    knownViolations,
  };
}
