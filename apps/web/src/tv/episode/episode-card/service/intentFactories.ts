import type { ActionContext, ActionResult, UserIntentAction } from './actionContract';

type Void = void;

export interface WatchDeps {
  registerPlayback: (ctx: ActionContext) => Promise<void>;
  openPlayback: (ctx: ActionContext) => Promise<void>;
  syncList: (ctx: ActionContext) => Promise<void>;
}

export interface DownloadDeps {
  requestDownloadStart: (ctx: ActionContext) => Promise<void>;
  syncList: (ctx: ActionContext) => Promise<void>;
}

export interface CancelDownloadDeps {
  requestDownloadCancel: (ctx: ActionContext) => Promise<void>;
  syncList: (ctx: ActionContext) => Promise<void>;
}

export interface DeleteFileDeps {
  deleteDownloadedFile: (ctx: ActionContext) => Promise<void>;
  removeDownloadedRecord: (ctx: ActionContext) => Promise<void>;
  syncList: (ctx: ActionContext) => Promise<void>;
}

export interface MonitorDeps {
  setMonitoring: (on: boolean, ctx: ActionContext) => Promise<void>;
  syncList: (ctx: ActionContext) => Promise<void>;
}

export interface UndoRemovalDeps {
  restoreRemovedItem: (ctx: ActionContext) => Promise<void>;
  syncList: (ctx: ActionContext) => Promise<void>;
}

export interface ShowReasonDeps {
  openReasonDialog: (ctx: ActionContext) => Promise<void>;
}

const ok = (): ActionResult<Void> => ({ status: 'success' });

function makeWatchLike(id: 'watch' | 'retry', deps: WatchDeps): UserIntentAction<WatchDeps> {
  return {
    id,
    async *run(ctx) {
      yield { status: 'pending' };
      await deps.registerPlayback(ctx);
      yield { status: 'running' };
      await deps.openPlayback(ctx);
      await deps.syncList(ctx);
      return ok();
    },
  };
}

export function createWatchAction(deps: WatchDeps): UserIntentAction<WatchDeps> {
  return makeWatchLike('watch', deps);
}

export function createRetryAction(deps: WatchDeps): UserIntentAction<WatchDeps> {
  return makeWatchLike('retry', deps);
}

export function createDownloadAction(deps: DownloadDeps): UserIntentAction<DownloadDeps> {
  return {
    id: 'download',
    async *run(ctx) {
      yield { status: 'pending' };
      await deps.requestDownloadStart(ctx);
      await deps.syncList(ctx);
      return ok();
    },
  };
}

export function createCancelDownloadAction(
  deps: CancelDownloadDeps,
): UserIntentAction<CancelDownloadDeps> {
  return {
    id: 'cancel-download',
    async *run(ctx) {
      yield { status: 'pending' };
      await deps.requestDownloadCancel(ctx);
      await deps.syncList(ctx);
      return ok();
    },
  };
}

export function createDeleteFileAction(deps: DeleteFileDeps): UserIntentAction<DeleteFileDeps> {
  return {
    id: 'delete-file',
    async *run(ctx) {
      yield { status: 'pending' };
      await deps.deleteDownloadedFile(ctx);
      yield { status: 'running' };
      await deps.removeDownloadedRecord(ctx);
      await deps.syncList(ctx);
      return ok();
    },
  };
}

export function createMonitorAction(deps: MonitorDeps): UserIntentAction<MonitorDeps> {
  return {
    id: 'monitor',
    async *run(ctx) {
      yield { status: 'pending' };
      await deps.setMonitoring(true, ctx);
      await deps.syncList(ctx);
      return ok();
    },
  };
}

export function createUnmonitorAction(deps: MonitorDeps): UserIntentAction<MonitorDeps> {
  return {
    id: 'unmonitor',
    async *run(ctx) {
      yield { status: 'pending' };
      await deps.setMonitoring(false, ctx);
      await deps.syncList(ctx);
      return ok();
    },
  };
}

export function createUndoRemovalAction(deps: UndoRemovalDeps): UserIntentAction<UndoRemovalDeps> {
  return {
    id: 'undo-removal',
    async *run(ctx) {
      yield { status: 'pending' };
      await deps.restoreRemovedItem(ctx);
      await deps.syncList(ctx);
      return ok();
    },
  };
}

export function createShowReasonAction(deps: ShowReasonDeps): UserIntentAction<ShowReasonDeps> {
  return {
    id: 'show-reason',
    async *run(ctx) {
      yield { status: 'running' };
      await deps.openReasonDialog(ctx);
      return ok();
    },
  };
}
