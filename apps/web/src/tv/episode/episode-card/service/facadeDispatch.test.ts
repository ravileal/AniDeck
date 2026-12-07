import { describe, expect, it } from 'vitest';
import { EpisodeActionService } from './facade';
import { buildEpisodeIntentRegistry } from './intentRegistry';
import type { EpisodeActionState } from './state';

const base = (overrides: Partial<EpisodeActionState>): EpisodeActionState => ({
  state: 'missing',
  key: 'k1',
  code: 'S01E01',
  title: 'Episódio um',
  percent: null,
  playable: false,
  cancelable: false,
  monitored: false,
  monitorError: false,
  ...overrides,
});

const deps = () => {
  const calls: string[] = [];
  return {
    calls,
    deps: {
      registerPlayback: async () => {
        calls.push('registerPlayback');
      },
      openPlayback: async () => {
        calls.push('openPlayback');
      },
      requestDownloadStart: async () => {
        calls.push('requestDownloadStart');
      },
      requestDownloadCancel: async () => {
        calls.push('requestDownloadCancel');
      },
      deleteDownloadedFile: async () => {
        calls.push('deleteDownloadedFile');
      },
      removeDownloadedRecord: async () => {
        calls.push('removeDownloadedRecord');
      },
      restoreRemovedItem: async () => {
        calls.push('restoreRemovedItem');
      },
      setMonitoring: async (on: boolean) => {
        calls.push(`setMonitoring:${on}`);
      },
      syncList: async () => {
        calls.push('syncList');
      },
      openReasonDialog: async () => {
        calls.push('openReasonDialog');
      },
    },
  };
};

describe('EpisodeActionService.dispatchPress', () => {
  it('validates then executes mapped intent action', async () => {
    const service = new EpisodeActionService();
    const { calls, deps: d } = deps();
    const registry = buildEpisodeIntentRegistry(d);
    const events: string[] = [];

    const result = await service.dispatchPress({
      slot: 'secondary',
      state: base({ state: 'missing' }),
      registry,
      onEvent: (e) => events.push(e.status),
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.intentId).toBe('download');
      expect(calls).toEqual(['requestDownloadStart', 'syncList']);
    }
    expect(events).toContain('pending');
  });

  it('refuses invalid press without executing system actions', async () => {
    const service = new EpisodeActionService();
    const { calls, deps: d } = deps();
    const registry = buildEpisodeIntentRegistry(d);

    const result = await service.dispatchPress({
      slot: 'secondary',
      state: base({ state: 'unavailable' }),
      registry,
    });

    expect(result.ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it('maps monitor action to monitor/unmonitor by state', async () => {
    const service = new EpisodeActionService();
    const { calls, deps: d } = deps();
    const registry = buildEpisodeIntentRegistry(d);

    await service.dispatchPress({
      slot: 'secondary',
      state: base({ state: 'upcoming', monitored: false }),
      registry,
    });
    expect(calls).toEqual(['setMonitoring:true', 'syncList']);

    calls.length = 0;
    await service.dispatchPress({
      slot: 'secondary',
      state: base({ state: 'upcoming', monitored: true }),
      registry,
    });
    expect(calls).toEqual(['setMonitoring:false', 'syncList']);
  });
});
