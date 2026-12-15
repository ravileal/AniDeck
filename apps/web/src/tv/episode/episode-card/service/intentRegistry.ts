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
import type {
  CancelDownloadDeps,
  DeleteFileDeps,
  DownloadDeps,
  MonitorDeps,
  ShowReasonDeps,
  UndoRemovalDeps,
  WatchDeps,
} from './intentFactories';

export interface SystemActionDeps
  extends
    WatchDeps,
    DownloadDeps,
    CancelDownloadDeps,
    DeleteFileDeps,
    MonitorDeps,
    UndoRemovalDeps,
    ShowReasonDeps {}

export type EpisodeIntentId =
  | 'watch'
  | 'retry'
  | 'download'
  | 'cancel-download'
  | 'delete-file'
  | 'monitor'
  | 'unmonitor'
  | 'undo-removal'
  | 'show-reason';

export function buildEpisodeIntentRegistry(deps: SystemActionDeps) {
  return {
    watch: createWatchAction(deps),
    retry: createRetryAction(deps),
    download: createDownloadAction(deps),
    'cancel-download': createCancelDownloadAction(deps),
    'delete-file': createDeleteFileAction(deps),
    monitor: createMonitorAction(deps),
    unmonitor: createUnmonitorAction(deps),
    'undo-removal': createUndoRemovalAction(deps),
    'show-reason': createShowReasonAction(deps),
  } as const;
}

export type EpisodeIntentRegistry = ReturnType<typeof buildEpisodeIntentRegistry>;
