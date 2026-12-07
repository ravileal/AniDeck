import { describe, expect, it } from 'vitest';
import { runAction } from './actionRunner';
import {
  createCancelDownloadAction,
  createDeleteFileAction,
  createDownloadAction,
  createMonitorAction,
  createRetryAction,
  createShowReasonAction,
  createUndoRemovalAction,
  createUnmonitorAction,
  createWatchAction,
} from './intentFactories';

const ctx = () => ({ signal: new AbortController().signal });

describe('intent factories', () => {
  it('watch: registers playback, opens playback, syncs list', async () => {
    const calls: string[] = [];
    const action = createWatchAction({
      registerPlayback: async () => {
        calls.push('register');
      },
      openPlayback: async () => {
        calls.push('open');
      },
      syncList: async () => {
        calls.push('sync');
      },
    });
    const events: unknown[] = [];
    const result = await runAction(action, ctx(), undefined as never, (e) => events.push(e.status));
    expect(calls).toEqual(['register', 'open', 'sync']);
    expect(events).toContain('pending');
    expect(result.status).toBe('success');
  });

  it('retry: reuses the same system sequence as watch', async () => {
    const calls: string[] = [];
    const action = createRetryAction({
      registerPlayback: async () => {
        calls.push('register');
      },
      openPlayback: async () => {
        calls.push('open');
      },
      syncList: async () => {
        calls.push('sync');
      },
    });
    const result = await runAction(action, ctx(), undefined as never);
    expect(calls).toEqual(['register', 'open', 'sync']);
    expect(result.status).toBe('success');
  });

  it('download: requests download start and syncs', async () => {
    const calls: string[] = [];
    const action = createDownloadAction({
      requestDownloadStart: async () => {
        calls.push('start');
      },
      syncList: async () => {
        calls.push('sync');
      },
    });
    const result = await runAction(action, ctx(), undefined as never);
    expect(calls).toEqual(['start', 'sync']);
    expect(result.status).toBe('success');
  });

  it('cancel download: requests cancel and syncs', async () => {
    const calls: string[] = [];
    const action = createCancelDownloadAction({
      requestDownloadCancel: async () => {
        calls.push('cancel');
      },
      syncList: async () => {
        calls.push('sync');
      },
    });
    const result = await runAction(action, ctx(), undefined as never);
    expect(calls).toEqual(['cancel', 'sync']);
    expect(result.status).toBe('success');
  });

  it('delete file: deletes file, removes record, syncs', async () => {
    const calls: string[] = [];
    const action = createDeleteFileAction({
      deleteDownloadedFile: async () => {
        calls.push('file');
      },
      removeDownloadedRecord: async () => {
        calls.push('record');
      },
      syncList: async () => {
        calls.push('sync');
      },
    });
    const result = await runAction(action, ctx(), undefined as never);
    expect(calls).toEqual(['file', 'record', 'sync']);
    expect(result.status).toBe('success');
  });

  it('monitor: sets monitoring on and syncs', async () => {
    const calls: unknown[] = [];
    const action = createMonitorAction({
      setMonitoring: async (on) => {
        calls.push(on);
      },
      syncList: async () => {
        calls.push('sync');
      },
    });
    const result = await runAction(action, ctx(), undefined as never);
    expect(calls).toEqual([true, 'sync']);
    expect(result.status).toBe('success');
  });

  it('unmonitor: sets monitoring off and syncs', async () => {
    const calls: unknown[] = [];
    const action = createUnmonitorAction({
      setMonitoring: async (on) => {
        calls.push(on);
      },
      syncList: async () => {
        calls.push('sync');
      },
    });
    const result = await runAction(action, ctx(), undefined as never);
    expect(calls).toEqual([false, 'sync']);
    expect(result.status).toBe('success');
  });

  it('undo removal: restores item and syncs', async () => {
    const calls: string[] = [];
    const action = createUndoRemovalAction({
      restoreRemovedItem: async () => {
        calls.push('restore');
      },
      syncList: async () => {
        calls.push('sync');
      },
    });
    const result = await runAction(action, ctx(), undefined as never);
    expect(calls).toEqual(['restore', 'sync']);
    expect(result.status).toBe('success');
  });

  it('show reason: opens reason dialog (local UI action) and succeeds', async () => {
    const calls: string[] = [];
    const action = createShowReasonAction({
      openReasonDialog: async () => {
        calls.push('dialog');
      },
    });
    const result = await runAction(action, ctx(), undefined as never);
    expect(calls).toEqual(['dialog']);
    expect(result.status).toBe('success');
  });
});
