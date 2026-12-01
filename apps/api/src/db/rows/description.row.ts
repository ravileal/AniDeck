/** One row of `release_descriptions` as stored: `files`/`file_sizes` are JSON TEXT. */
export interface DescriptionRow {
  readonly url: string;
  readonly indexer: string;
  readonly text: string;
  readonly files: string;
  readonly file_sizes: string | null;
  readonly parser_version: number | null;
  readonly fetched_at: string;
  /** LRU clock (`touch`); the cache evicts by it, so the stored shape carries it too. */
  readonly used_at: string;
}
