import { describe, expect, it } from 'vitest';
import { buildEpisodeIntentRegistry } from './intentRegistry';
import { runAction } from './actionRunner';

const ctx = () => ({ signal: new AbortController().signal });

describe('intent registry', () => {
  it('builds the 9 user intents with injected system actions', async () => {
    const calls: string[] = [];
    const registry = buildEpisodeIntentRegistry({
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
      setMonitoring: async (on) => {
        calls.push(`setMonitoring:${on}`);
      },
      syncList: async () => {
        calls.push('syncList');
      },
      openReasonDialog: async () => {
        calls.push('openReasonDialog');
      },
    });

    expect(Object.keys(registry).sort()).toEqual([
      'cancel-download',
      'delete-file',
      'download',
      'monitor',
      'retry',
      'show-reason',
      'undo-removal',
      'unmonitor',
      'watch',
    ]);

    calls.length = 0;
    await runAction(registry.watch, ctx(), undefined as never);
    expect(calls).toEqual(['registerPlayback', 'openPlayback', 'syncList']);

    calls.length = 0;
    await runAction(registry['cancel-download'], ctx(), undefined as never);
    expect(calls).toEqual(['requestDownloadCancel', 'syncList']);
  });
});
