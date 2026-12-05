import type { DataTableColumn } from '@ravileal/ui';
import type { TransferVerdict } from '../../api/transfer';
import type { EpisodeDTO } from '../../api/types';
import {
  EpisodeActionsCell,
  EpisodeLeadControl,
  EpisodeStatusCell,
} from '../components/EpisodeRow';
import { airDateColumn, showsAirDates } from '../components/airDate';
import { episodeCode, rowKey } from './rows';

/**
 * The five columns of the episode table (T26.3, T9.17).
 *
 * The leading glyph column is the row's entry to the approved-release picker in every state, the
 * number is plain text (the api never fills `title`, so a title column printed the number twice),
 * and the trailing `Ação` column holds the state-dependent verbs. The columns are data, not JSX in
 * the page, so the table component below only arranges them.
 */
export interface EpisodeActionHandlers {
  onDetails: (episode: EpisodeDTO) => void;
  onGrab: (episode: EpisodeDTO) => void;
  onOptions: (episode: EpisodeDTO) => void;
  /** `PATCH …/episodes/:season/:number`; never called for a synthetic row (T20.1). */
  onMonitor: (episode: EpisodeDTO, monitored: boolean) => void;
  /** The user's own watched marker, also for an episode with no file (T45). */
  onWatched: (episode: EpisodeDTO, watched: boolean) => void;
  /**
   * Deletes the episode's file (T44, two clicks since T64): called only for a trash that is already
   * armed, so the `DELETE` is the second click and never the first.
   */
  onDeleteFile: (episode: EpisodeDTO) => void;
  /** T64: the first click on the trash — it arms the control and writes nothing. */
  onArmDelete: (episode: EpisodeDTO) => void;
  onCancel: (episode: EpisodeDTO) => void;
  onRetry: (episode: EpisodeDTO) => void;
  /** Moves a waiting download to the front of the client's queue. */
  onJumpQueue: (episode: EpisodeDTO) => void;
  /** Removes a waiting download from the client's queue (the existing cancel). */
  onRemoveFromQueue: (episode: EpisodeDTO) => void;
  /**
   * T47: asks the api to probe the player again for this episode's file. The retry of a preparation
   * failure, distinct from retrying a failed download (which re-delivers the torrent).
   */
  onRetryPrepare: (episode: EpisodeDTO) => void;
  busyKey: string | null;
  /** `season:number` of the row whose file is being deleted right now (T64). */
  removingKey: string | null;
  /** `season:number` of the row that is leaving, while its undo window is open (T54/T64). */
  removedKey: string | null;
  /** `season:number` of the row whose trash is armed and waiting for the second click (T64). */
  armedKey: string | null;
  /** Download share per `season:number`, for the download button's filled border (T85). */
  progressFor: ReadonlyMap<string, number>;
  /** The client's own verdict per `season:number`: only this may say the row is downloading. */
  transferFor: ReadonlyMap<string, TransferVerdict>;
  movie: boolean;
  /** The series already ended: no row of it is ahead of the user (T27). */
  finished: boolean;
  /** Series title, so `▶ Assistir` names the episode the player will open (T36). */
  seriesTitle: string;
  /**
   * The season's rows, so the `Lançamento` column follows the data: built when a row has a date,
   * absent when none does — an empty date column is 207 px of the episode list nobody uses.
   */
  episodes: readonly EpisodeDTO[];
}

/** The episode number: plain text since T26.3 — the picker moved to its own leading column. */
const episodeCodeStyle = {
  fontWeight: 600,
  fontVariantNumeric: 'tabular-nums',
} as const;

export const buildEpisodeColumns = ({
  onDetails,
  onGrab,
  onOptions,
  onMonitor,
  onWatched,
  onDeleteFile,
  onArmDelete,
  onCancel,
  onRetry,
  onRetryPrepare,
  onJumpQueue,
  onRemoveFromQueue,
  busyKey,
  removingKey,
  removedKey,
  armedKey,
  progressFor,
  transferFor,
  movie,
  finished,
  seriesTitle,
  episodes,
}: EpisodeActionHandlers): DataTableColumn<EpisodeDTO>[] => [
  {
    key: 'options',
    // A leading icon column, not a repeated `Episódio` header: the glyph is the row's entry to the
    // approved-release picker in every state (T26.3), while the trailing `Ação` column keeps the
    // state-dependent buttons. An imported or failed row may still choose another release.
    header: '',
    label: 'Opções',
    width: 44,
    align: 'center',
    render: (episode) => (
      <EpisodeLeadControl
        episode={episode}
        code={episodeCode(episode, movie)}
        transfer={transferFor.get(rowKey(episode)) ?? null}
        percent={progressFor.get(rowKey(episode)) ?? null}
        disabled={busyKey !== null && busyKey !== rowKey(episode)}
        onOpen={onOptions}
        onRemoveFromQueue={onRemoveFromQueue}
      />
    ),
  },
  {
    key: 'number',
    header: 'Episódio',
    width: 90,
    // The api never fills `title`, so the old `Título` column printed `Episódio N` beside `E0N`:
    // two columns of the same number. The number is plain emphasised text now (T26.3). A film is
    // one row: `E01` would claim an episode number it does not have (T9.15).
    render: (episode) => <span style={episodeCodeStyle}>{episodeCode(episode, movie)}</span>,
  },
  ...airDateColumn(showsAirDates(episodes)),
  {
    key: 'status',
    header: 'Status',
    width: 170,
    align: 'center',
    render: (episode) => (
      <EpisodeStatusCell
        episode={episode}
        code={episodeCode(episode, movie)}
        finished={finished}
        transfer={transferFor.get(rowKey(episode)) ?? null}
        onDetails={onDetails}
      />
    ),
  },
  {
    key: 'action',
    header: 'Ação',
    // Wider than the other cells because the player, the state's action and the row's icon controls
    // share it: the watched marker, the per-episode stopwatch and the file delete (T45).
    width: 360,
    align: 'center',
    render: (episode) => (
      <EpisodeActionsCell
        episode={episode}
        code={episodeCode(episode, movie)}
        finished={finished}
        seriesTitle={seriesTitle}
        busy={busyKey === rowKey(episode)}
        removing={removingKey === rowKey(episode)}
        removed={removedKey === rowKey(episode)}
        armed={armedKey === rowKey(episode)}
        transfer={transferFor.get(rowKey(episode)) ?? null}
        disabled={busyKey !== null && busyKey !== rowKey(episode)}
        onGrab={onGrab}
        onCancel={onCancel}
        onRetry={onRetry}
        onDeleteFile={onDeleteFile}
        onArmDelete={onArmDelete}
        onMonitor={onMonitor}
        onWatched={onWatched}
        onRetryPrepare={onRetryPrepare}
        onJumpQueue={onJumpQueue}
        onRemoveFromQueue={onRemoveFromQueue}
      />
    ),
  },
];
