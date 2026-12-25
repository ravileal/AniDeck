import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  queueEpisodesLabel,
  queueIndexerLabel,
  queueRowStateLabel,
  queueTranslationLabel,
  queueTranslationTitle,
} from '../queue';
import { parseQueueSnapshot } from '../queueStream';
import type { QueueItemDTO } from '../types';

/**
 * The consumer half of `contracts/http/queue-item.v1.json`.
 *
 * The api spec `apps/api/test/contract/queue-item-shape.spec.ts` writes that file from the body the
 * real route answers; this one reads the same bytes through the real parser and pins what the web
 * does with them. The point is not that the row parses — the frame parser is deliberately narrow —
 * but that the *shape* is agreed: every key the fixture carries is either consumed by a screen or
 * listed below as tolerated with a reason, and a field the producer adds turns this red until
 * somebody decides which of the two it is.
 */

/**
 * The repo root, found by walking up to the workspace manifest: vitest runs from `apps/web` under
 * `npx` and from the root under `nx`, and jsdom gives `import.meta.url` an http base, so neither the
 * cwd nor the module URL alone is a stable anchor.
 */
const repoRoot = (): string => {
  let dir = process.cwd();
  for (;;) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) throw new Error('pnpm-workspace.yaml not found above the test cwd');
    dir = parent;
  }
};

const FIXTURE_PATH = join(repoRoot(), 'contracts/http/queue-item.v1.json');

/** The committed body, byte for byte the one the producer spec wrote. */
const fixture = (): QueueItemDTO => JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as QueueItemDTO;

/** A `queue` frame as the api builds it, with the fixture as its only row. */
const FRAME_REVISION = 1;
const FRAME_GENERATED_AT = '2026-01-01T00:00:00.000Z';

const parsed = (): QueueItemDTO => {
  const snapshot = parseQueueSnapshot(
    JSON.stringify({
      revision: FRAME_REVISION,
      generatedAt: FRAME_GENERATED_AT,
      count: 1,
      items: [fixture()],
    }),
  );
  if (snapshot === null) throw new Error('the queue frame parser refused the committed fixture');
  const [item] = snapshot.items;
  if (item === undefined) throw new Error('the parsed frame carried no row');
  return item;
};

/**
 * Every top-level key the web reads, with the module that reads it. A key belongs here only when
 * removing it would change what a screen shows.
 */
const CONSUMED_KEYS = {
  id: 'The row key and the download id every action addresses.',
  seriesId: 'Opens the series from the row.',
  releaseId: 'Links the row back to the release it came from.',
  season: '`queueEpisodesLabel` prints it.',
  episodes: '`queueEpisodesLabel` prints the span.',
  state: '`queueRowStateLabel` and `queueStateTone` read it.',
  phase: '`queueRowStateLabel` prefers the phase over the state (T71).',
  prepareError: 'The row says why the player refused the torrent.',
  attempts: 'The retry button counts the attempts.',
  lastError: 'The row shows the failure reason.',
  removedEpisodes: '`hasRemovedFiles` marks a row whose library file was deleted.',
  downloadRemovedAt: '`canDeleteQueueFiles` hides the delete action once the payload is gone.',
  pausedAt: '`isPausedQueueItem`, `canPauseQueueItem` and `canResumeQueueItem` read it.',
  jumpedAt: '`deriveQueueRowState` tells a jumped row from one still waiting in the queue.',
  swap: 'The row announces the last swap of the chain.',
  createdAt: 'The row is ordered by it.',
  updatedAt: 'The row shows the last change.',
  series: 'The row title.',
  source: 'The indexer badge, the size and the infohash that joins the live torrent.',
  timeline: 'The expandable timeline of the row.',
  files: 'The imported-file list of the row.',
  translation: 'The subtitle chip and its hover line.',
} as const satisfies Partial<Record<keyof QueueItemDTO, string>>;

/**
 * Keys the body carries that no screen reads. A new api field has to land here with its reason (or
 * in `CONSUMED_KEYS`), which is the explicit decision this fixture exists to force.
 */
const TOLERATED_KEYS = {
  chainId:
    'Internal: the history modal re-reads the chain from `/queue/:id/history`; no row renders it.',
  queuePriority:
    'Ordering: the api sorts `GET /queue` by it; the stream already carries the resulting order.',
} as const satisfies Partial<Record<keyof QueueItemDTO, string>>;

const DECLARED_KEYS: readonly (keyof QueueItemDTO)[] = [
  ...(Object.keys(CONSUMED_KEYS) as (keyof QueueItemDTO)[]),
  ...(Object.keys(TOLERATED_KEYS) as (keyof QueueItemDTO)[]),
];

type RequiredKey = {
  [K in keyof QueueItemDTO]-?: undefined extends QueueItemDTO[K] ? never : K;
}[keyof QueueItemDTO];

/** The fields the type declares without `?`: a parsed row missing one of them is broken. */
const REQUIRED_KEYS = [
  'id',
  'seriesId',
  'releaseId',
  'season',
  'episodes',
  'state',
  'attempts',
  'lastError',
  'removedEpisodes',
  'createdAt',
  'updatedAt',
  'series',
  'source',
  'timeline',
  'files',
  'translation',
  'phase',
  'prepareError',
  'downloadRemovedAt',
  'pausedAt',
  'queuePriority',
  'jumpedAt',
  'chainId',
  'swap',
] as const satisfies readonly RequiredKey[];

/**
 * Compile-time half of the required-field guard: a new required field on `QueueItemDTO` that is not
 * listed above makes this constant's type stop being `true`.
 */
type UnlistedRequiredKey = Exclude<RequiredKey, (typeof REQUIRED_KEYS)[number]>;
const EVERY_REQUIRED_KEY_IS_LISTED: UnlistedRequiredKey extends never ? true : UnlistedRequiredKey =
  true;

describe('the committed queue item fixture, as the web reads it', () => {
  it('declares every key the fixture carries, so a new api field cannot arrive unnoticed', () => {
    const fixtureKeys = Object.keys(fixture()).sort();
    expect(fixtureKeys).toEqual([...DECLARED_KEYS].sort());
  });

  it('survives the queue frame parser with every declared key intact', () => {
    const wire = fixture();
    const item = parsed();

    expect(EVERY_REQUIRED_KEY_IS_LISTED).toBe(true);
    expect(Object.keys(item).sort()).toEqual(Object.keys(wire).sort());
    for (const key of DECLARED_KEYS) expect(item[key]).toBeDefined();
  });

  it('never leaves a required field of the parsed row undefined', () => {
    const item = parsed();
    for (const key of REQUIRED_KEYS) expect(item[key]).not.toBeUndefined();
  });

  it('keeps the fields the row is read for: removedEpisodes, files, chainId, swap, infohash', () => {
    const wire = fixture();
    const item = parsed();

    expect(item.removedEpisodes).toEqual(wire.removedEpisodes);
    expect(item.removedEpisodes.length).toBeGreaterThan(0);
    expect(item.files).toEqual(wire.files);
    expect(item.files.length).toBeGreaterThan(0);
    expect(item.chainId).toBe(wire.chainId);
    expect(item.chainId).toBe(wire.id);
    expect(item.swap).toEqual(wire.swap);
    expect(item.swap?.reason).toBe('no_peers');
    expect(item.source?.infoHash).toBe(wire.source?.infoHash);
    expect(item.source?.infoHash).toBe(wire.source?.infoHash?.toLowerCase());
  });

  it('pins the nested shapes, including the translation vocabulary the api really sends', () => {
    const item = parsed();

    expect(Object.keys(item.series).sort()).toEqual(['id', 'title']);
    expect(Object.keys(item.source ?? {}).sort()).toEqual([
      'category',
      'indexer',
      'infoHash',
      'pageUrl',
      'size',
      'title',
    ]);
    expect(Object.keys(item.files[0] ?? {}).sort()).toEqual(['episode', 'name', 'path', 'size']);
    expect(Object.keys(item.swap ?? {}).sort()).toEqual(['at', 'count', 'reason']);

    // `progress` and `status: 'translating'` live in the web type but never on the wire: the chip
    // reads the status verbatim and must not require a share it will not receive.
    expect(Object.keys(item.translation ?? {}).sort()).toEqual(['at', 'reason', 'status']);
    expect(['ok', 'skipped', 'failure', 'deferred']).toContain(item.translation?.status);
  });

  it('feeds the screen helpers from the fixture values', () => {
    const item = parsed();
    const translation = item.translation;
    if (translation === null) throw new Error('the fixture no longer carries a translation');

    expect(queueEpisodesLabel(item.season, item.episodes)).toBe('S01E01-E02');
    expect(queueRowStateLabel(item)).toBe('Importado');
    expect(queueIndexerLabel(item.source?.indexer ?? '')).toBe('Nyaa');
    expect(queueTranslationLabel(translation)).toMatch(/^Traduzido \d{2}:\d{2}$/);
    // No `progress` on the wire, and `reason` is `null`: the hover line is the moment alone.
    expect(queueTranslationTitle(translation)).toBe(translation.at);
  });
});
