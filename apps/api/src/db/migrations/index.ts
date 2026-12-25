import type { Knex } from 'knex';
import * as init from './20261030000001_init.js';
import * as indexes from './20261030000002_indexes.js';
import * as blocklist from './20261030000003_blocklist.js';
import * as seriesScoreProfile from './20261031000001_series_score_profile.js';
import * as seriesSeasonIndex from './20261031000002_series_season_index.js';
import * as seriesAutoDownload from './20261031000003_series_auto_download.js';
import * as releasePublishedAt from './20261031000004_release_published_at.js';
import * as seriesAiring from './20261031000005_series_airing.js';
import * as settings from './20261031000006_settings.js';
import * as releaseDescriptions from './20261101000001_release_descriptions.js';
import * as dropEpisodePackWeight from './20261102000001_drop_episode_pack_weight.js';
import * as descriptionFileSizes from './20261104000001_description_file_sizes.js';
import * as descriptionParserVersion from './20261104000002_description_parser_version.js';
import * as seedersNullable from './20261104000003_seeders_nullable.js';
import * as queueItemRemovals from './20261105000001_queue_item_removals.js';
import * as episodeFileSourcePath from './20261105000002_episode_file_source_path.js';
import * as queueItemTranslations from './20261106000001_queue_item_translations.js';
import * as queueItemSwaps from './20261107000001_queue_item_swaps.js';
import * as episodeFileMethod from './20261113000001_episode_file_method.js';
import * as episodeProgress from './20261113000002_episode_progress.js';
import * as seriesBannerImage from './20261113000003_series_banner_image.js';
import * as seriesGenresStudiosScore from './20261113000004_series_genres_studios_score.js';
import * as seriesDescription from './20261113000005_series_description.js';
import * as blocklistTransientPeers from './20261116000001_blocklist_transient_peers.js';
import * as seriesDescriptionPt from './20261116000002_series_description_pt.js';
import * as queuePausedAt from './20261116000003_queue_paused_at.js';
import * as episodeWatched from './20261116000004_episode_watched.js';
import * as queueItemPrepareState from './20261121000001_queue_item_prepare_state.js';
import * as episodeFileQueueItem from './20261201000001_episode_file_queue_item.js';
import * as queueItemJump from './20261204000001_queue_item_jump.js';
import * as playerPendingSessions from './20261214000001_player_pending_sessions.js';
import * as episodeFilePlayback from './20261219000001_episode_file_playback.js';
import * as queueOutbox from './20261219000002_queue_outbox.js';
import * as translationJobs from './20261225000001_translation_jobs.js';

/**
 * Migrations are exported as a typed list rather than discovered from the filesystem.
 *
 * Why: the API is ESM/NodeNext and the tests run through vita-node, so `.ts` migration files cannot
 * be dynamically `require`d the way knex's default directory loader does it. A static source still
 * goes through `knex.migrate` (the `knex_migrations` bookkeeping table, batch numbers, per-migration
 * transactions and real `down()` execution), it is just resolved by name from this list. File names
 * keep the knex timestamp convention (`YYYYMMDDHHmmss_name`), and the list is sorted by name.
 */

export interface MigrationModule {
  up(knex: Knex): Promise<void>;
  down(knex: Knex): Promise<void>;
}

export interface NamedMigration extends MigrationModule {
  readonly name: string;
}

const NAMED: NamedMigration[] = [
  { name: '20261030000001_init', ...init },
  { name: '20261030000002_indexes', ...indexes },
  { name: '20261030000003_blocklist', ...blocklist },
  { name: '20261031000001_series_score_profile', ...seriesScoreProfile },
  { name: '20261031000002_series_season_index', ...seriesSeasonIndex },
  { name: '20261031000003_series_auto_download', ...seriesAutoDownload },
  { name: '20261031000004_release_published_at', ...releasePublishedAt },
  { name: '20261031000005_series_airing', ...seriesAiring },
  { name: '20261031000006_settings', ...settings },
  { name: '20261101000001_release_descriptions', ...releaseDescriptions },
  { name: '20261102000001_drop_episode_pack_weight', ...dropEpisodePackWeight },
  { name: '20261104000001_description_file_sizes', ...descriptionFileSizes },
  { name: '20261104000002_description_parser_version', ...descriptionParserVersion },
  { name: '20261104000003_seeders_nullable', ...seedersNullable },
  { name: '20261105000001_queue_item_removals', ...queueItemRemovals },
  { name: '20261105000002_episode_file_source_path', ...episodeFileSourcePath },
  { name: '20261106000001_queue_item_translations', ...queueItemTranslations },
  { name: '20261107000001_queue_item_swaps', ...queueItemSwaps },
  { name: '20261113000001_episode_file_method', ...episodeFileMethod },
  { name: '20261113000002_episode_progress', ...episodeProgress },
  { name: '20261113000003_series_banner_image', ...seriesBannerImage },
  { name: '20261113000004_series_genres_studios_score', ...seriesGenresStudiosScore },
  { name: '20261113000005_series_description', ...seriesDescription },
  { name: '20261116000001_blocklist_transient_peers', ...blocklistTransientPeers },
  { name: '20261116000002_series_description_pt', ...seriesDescriptionPt },
  { name: '20261116000003_queue_paused_at', ...queuePausedAt },
  { name: '20261116000004_episode_watched', ...episodeWatched },
  { name: '20261121000001_queue_item_prepare_state', ...queueItemPrepareState },
  { name: '20261201000001_episode_file_queue_item', ...episodeFileQueueItem },
  { name: '20261204000001_queue_item_jump', ...queueItemJump },
  { name: '20261214000001_player_pending_sessions', ...playerPendingSessions },
  { name: '20261219000001_episode_file_playback', ...episodeFilePlayback },
  { name: '20261219000002_queue_outbox', ...queueOutbox },
  { name: '20261225000001_translation_jobs', ...translationJobs },
];

export const migrations: readonly NamedMigration[] = [...NAMED].sort((left, right) =>
  left.name.localeCompare(right.name),
);

export const createMigrationSource = (
  list: readonly NamedMigration[] = migrations,
): Knex.MigrationSource<NamedMigration> => {
  const byName = new Map(list.map((migration) => [migration.name, migration]));

  return {
    // knex passes the configured `loadExtensions`; this source is already resolved, so it ignores them.
    async getMigrations(_loadExtensions: readonly string[] = []): Promise<NamedMigration[]> {
      return [...list].sort((left, right) => left.name.localeCompare(right.name));
    },
    getMigrationName(migration: NamedMigration): string {
      return migration.name;
    },
    async getMigration(migration: NamedMigration): Promise<Knex.Migration> {
      const found = byName.get(migration.name);
      if (!found) throw new Error(`unknown migration: ${migration.name}`);
      return { up: found.up, down: found.down };
    },
  };
};
