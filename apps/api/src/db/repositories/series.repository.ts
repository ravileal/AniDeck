import type { Knex } from 'knex';
import type { AiringState } from '../../series/series.airing.js';
import type { SeriesRepository } from '../ports.js';
import type {
  DescriptionTranslation,
  NewSeries,
  Series,
  SeriesFilter,
  SeriesMetadataFacts,
  SeriesUpdate,
} from '../types.js';
import { SEARCH_CANDIDATE_CAP, SeriesReads } from './series/series.reads.js';
import { SeriesWrites } from './series/series.writes.js';

/**
 * knex implementation of `SeriesRepository`; pure class, no Nest imports.
 *
 * The port stays one interface — callers do not care how many statements answer a read — while the
 * implementation is split by concern: `SeriesReads` owns every SELECT (the local search and the
 * metadata backfill's work list included) and `SeriesWrites` owns every mutation plus the read-back
 * that decides "no row matched". Both go through the same mapped row, so a write answers exactly
 * what a read would.
 */
export class KnexSeriesRepository implements SeriesRepository {
  private readonly reads: SeriesReads;
  private readonly writes: SeriesWrites;

  constructor(db: Knex) {
    this.reads = new SeriesReads(db);
    // Writes read back through this repository's own methods, the calls the single class made.
    this.writes = new SeriesWrites(db, this);
  }

  list(filter: SeriesFilter = {}): Promise<Series[]> {
    return this.reads.list(filter);
  }

  findById(id: number): Promise<Series | null> {
    return this.reads.findById(id);
  }

  findByAnilistId(anilistId: number): Promise<Series | null> {
    return this.reads.findByAnilistId(anilistId);
  }

  searchTitles(tokens: readonly string[], limit: number): Promise<Series[]> {
    return this.reads.searchTitles(tokens, limit);
  }

  create(input: NewSeries): Promise<Series> {
    return this.writes.create(input);
  }

  update(id: number, patch: SeriesUpdate): Promise<Series | null> {
    return this.writes.update(id, patch);
  }

  updateAiring(id: number, airing: AiringState): Promise<Series | null> {
    return this.writes.updateAiring(id, airing);
  }

  updateBannerImage(id: number, bannerImage: string | null): Promise<Series | null> {
    return this.writes.updateBannerImage(id, bannerImage);
  }

  updateMetadata(id: number, facts: SeriesMetadataFacts): Promise<Series | null> {
    return this.writes.updateMetadata(id, facts);
  }

  updateDescriptionTranslation(
    id: number,
    translation: DescriptionTranslation,
  ): Promise<Series | null> {
    return this.writes.updateDescriptionTranslation(id, translation);
  }

  listNeedingMetadata(limit: number): Promise<Series[]> {
    return this.reads.listNeedingMetadata(limit);
  }

  countNeedingMetadata(): Promise<number> {
    return this.reads.countNeedingMetadata();
  }

  delete(id: number): Promise<boolean> {
    return this.writes.delete(id);
  }

  count(): Promise<number> {
    return this.reads.count();
  }
}

/**
 * Re-exported because the metadata route caps its candidate list with it and imports it from this
 * module; the value itself belongs to the search query that enforces it.
 */
export { SEARCH_CANDIDATE_CAP };
