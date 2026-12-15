import { describe, expect, it } from 'vitest';
import type { AppConfig } from '../config/config.js';
import { PlayerSessions } from './player.sessions.js';
import type { PlayerPort } from './player.port.js';

/**
 * S71: a refused player stop used to live only in an in-memory map — an api
 * restart between the delete and the next retry cycle forgot it forever, and
 * the player kept the deleted episode's session/thumbs. The pending set is
 * persisted, so a fresh instance (the restart) still retries and drops it.
 */

const PATH = '/library/Show - S01E03.mkv';

const makeStore = () => {
  const rows = new Map<string, number>();
  return {
    rows,
    listPendingPlayerSessions: async () =>
      [...rows.entries()].map(([ref, attempts]) => ({ ref, attempts })),
    upsertPendingPlayerSession: async (ref: string, attempts: number) => {
      rows.set(ref, attempts);
    },
    deletePendingPlayerSession: async (ref: string) => {
      rows.delete(ref);
    },
  };
};

const makePlayer = () => {
  const player = {
    up: false,
    stoppedRefs: [] as string[],
    purgedPairs: [] as [string, number][],
    stopLibrarySession: async (ref: string): Promise<boolean> => {
      player.stoppedRefs.push(ref);
      return player.up;
    },
    purgeTorrentIndex: async (hash: string, index: number): Promise<boolean> => {
      player.purgedPairs.push([hash, index]);
      return player.up;
    },
  };
  return player;
};

const makeSessions = (store: ReturnType<typeof makeStore>, player: ReturnType<typeof makePlayer>) =>
  new PlayerSessions({
    config: { libraryPath: '/library' } as AppConfig,
    player: player as unknown as PlayerPort,
    logger: { warn: () => undefined, log: () => undefined } as never,
    pendingStore: store as never,
  });

describe('PlayerSessions — pending stops survive a restart (S71)', () => {
  it('retries a persisted pending stop after a restart and clears the store', async () => {
    const store = makeStore();
    const down = makePlayer();
    const before = makeSessions(store, down);

    const answer = await before.release([PATH]);
    expect(answer).toMatchObject({ stopped: 0, pending: 1, incomplete: true });
    expect(store.rows.size).toBe(1);

    // Restart: a new instance over the same store, player back up.
    const up = makePlayer();
    up.up = true;
    const after = makeSessions(store, up);

    expect(await after.retry()).toBe(0);
    expect(up.stoppedRefs).toHaveLength(1);
    expect(store.rows.size).toBe(0);
  });

  it('keeps the stop pending across instances while the player stays down', async () => {
    const store = makeStore();
    const down = makePlayer();
    const before = makeSessions(store, down);
    await before.release([PATH]);

    const stillDown = makePlayer();
    const after = makeSessions(store, stillDown);

    expect(await after.retry()).toBe(1);
    expect(store.rows.size).toBe(1);
  });

  it('persists a refused torrent purge and retries it after a restart (spec 49 D4)', async () => {
    const store = makeStore();
    const down = makePlayer();
    const before = makeSessions(store, down);

    await expect(before.purgeTorrentIndex('abc123', 2)).resolves.toBe(false);
    expect([...store.rows.keys()]).toEqual(['purge:abc123:2']);

    const up = makePlayer();
    up.up = true;
    const after = makeSessions(store, up);

    expect(await after.retry()).toBe(0);
    expect(up.purgedPairs).toEqual([['abc123', 2]]);
    expect(store.rows.size).toBe(0);
  });

  it('confirms a purge the player accepts and persists nothing', async () => {
    const store = makeStore();
    const up = makePlayer();
    up.up = true;
    const sessions = makeSessions(store, up);

    await expect(sessions.purgeTorrentIndex('abc123', 0)).resolves.toBe(true);
    expect(store.rows.size).toBe(0);
  });
});
