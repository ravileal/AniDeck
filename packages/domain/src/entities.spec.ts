import { describe, expect, it } from 'vitest';
import type {
  Episode,
  EpisodeFile,
  ParsedRelease,
  QueueItem,
  Release,
  ScoredRelease,
  Series,
  SubtitleVerdict,
} from './entities.js';

/**
 * Shape lock for contracts §DTOs.
 *
 * The `*DTO` interfaces below are transcribed from `docs/contracts.md` by hand. Assigning a domain
 * entity to one of them (and back) is a compile-time proof that the shared vocabulary still matches
 * the frozen contract; the runtime assertions pin the field names so a rename cannot slip through
 * with a passing typecheck alone (both sides would have been renamed together).
 */

interface SeriesDTO {
  id: number;
  anilistId: number;
  malId: number | null;
  titleRomaji: string;
  titleEnglish: string | null;
  titleNative: string | null;
  synonyms: string[];
  format: string;
  year: number | null;
  episodesTotal: number | null;
  rootFolder: string;
  monitored: boolean;
  coverImage: string | null;
  createdAt: string;
}

interface EpisodeFileDTO {
  id: number;
  episodeId: number;
  path: string;
  size: number;
  quality: string | null;
  releaseGroup: string | null;
  importedAt: string;
}

interface EpisodeDTO {
  id: number;
  seriesId: number;
  season: number;
  number: number;
  title: string | null;
  airDate: string | null;
  monitored: boolean;
  hasFile: boolean;
  file?: EpisodeFileDTO | null;
}

interface ReleaseDTO {
  id: number;
  seriesId: number;
  indexer: string;
  title: string;
  guid: string;
  infoHash: string | null;
  size: number;
  seeders: number;
  category: string | null;
  parsed: ParsedRelease;
  score: number;
  verdict: 'accepted' | 'rejected' | 'unsure';
  rejectedReason: string | null;
  reasons: string[];
  fetchedAt: string;
}

interface QueueItemDTO {
  id: string;
  seriesId: number;
  releaseId: number | null;
  season: number;
  episodes: number[];
  state:
    | 'queued'
    | 'published'
    | 'downloading'
    | 'importing'
    | 'imported'
    | 'failed'
    | 'cancelled'
    | 'swapped';
  attempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  transitions?: { from: string | null; to: string; eventId: number | null; at: string }[];
}

const CREATED_AT = '2026-10-30T03:00:00.000Z';
const HASH = '0123456789abcdef0123456789abcdef01234567';

const parsed: ParsedRelease = {
  resolution: '1080p',
  source: 'BD',
  codec: 'h265',
  audio: ['jpn', 'ptbr'],
  group: 'Erai-raws',
  season: 1,
  episodes: [3],
  isSeasonPack: false,
  isBatch: false,
  version: 2,
  subs: 'ptbr',
  confidence: 0.92,
};

const series: Series = {
  id: 12,
  anilistId: 104103,
  malId: 37349,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: 'やがて君になる',
  synonyms: ['Yagate Kimi ni Naru'],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  rootFolder: '/animes/Yagate Kimi ni Naru',
  monitored: true,
  coverImage: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx104103.jpg',
  createdAt: CREATED_AT,
};

const file: EpisodeFile = {
  id: 900,
  episodeId: 301,
  path: '/animes/Yagate Kimi ni Naru/Yagate Kimi ni Naru - S01E03 - Still Water.mkv',
  size: 1_234_567_890,
  quality: '1080p',
  releaseGroup: 'Erai-raws',
  importedAt: CREATED_AT,
};

const episode: Episode = {
  id: 301,
  seriesId: 12,
  season: 1,
  number: 3,
  title: 'Still Water',
  airDate: '2018-10-26',
  monitored: true,
  hasFile: true,
  file,
};

const scored: ScoredRelease = {
  score: 95,
  verdict: 'accepted',
  rejectedReason: null,
  reasons: ['ptbr_signal', 'preferred_group'],
};

const release: Release = {
  ...scored,
  id: 44,
  seriesId: 12,
  indexer: 'nyaa',
  title: '[Erai-raws] Yagate Kimi ni Naru - 03 [1080p][Multiple Subtitle][PT-BR]',
  guid: 'https://nyaa.si/view/1234567',
  infoHash: HASH,
  size: 1_234_567_890,
  seeders: 18,
  category: 'Anime - English-translated',
  parsed,
  fetchedAt: CREATED_AT,
};

const queueItem: QueueItem = {
  id: '5f1b8a3e-6d4c-4f8e-9a1b-2c3d4e5f6a7b',
  seriesId: 12,
  releaseId: 44,
  season: 1,
  episodes: [3],
  magnet: `magnet:?xt=urn:btih:${HASH}`,
  torrentUrl: null,
  infoHash: HASH,
  state: 'published',
  attempts: 1,
  lastError: 'cancelled_by_user',
  createdAt: CREATED_AT,
  updatedAt: CREATED_AT,
  transitions: [{ from: 'queued', to: 'published', eventId: 7, at: CREATED_AT }],
};

describe('entity shapes match contracts §DTOs', () => {
  it('Series carries every SeriesDTO field, both ways', () => {
    const dto: SeriesDTO = series;
    const back: Series = dto;

    expect(Object.keys(back).sort()).toEqual(Object.keys(dto).sort());
    expect(Object.keys(series).sort()).toEqual([
      'anilistId',
      'coverImage',
      'createdAt',
      'episodesTotal',
      'format',
      'id',
      'malId',
      'monitored',
      'rootFolder',
      'synonyms',
      'titleEnglish',
      'titleNative',
      'titleRomaji',
      'year',
    ]);
    expect(back.anilistId).toBe(104103);
  });

  it('Episode and EpisodeFile nest as EpisodeDTO.file', () => {
    // One direction only: `EpisodeDTO.file` is optional, the domain episode always knows its file.
    const dto: EpisodeDTO = episode;
    const fileDto: EpisodeFileDTO = file;
    const back: Episode = { ...dto, file: dto.file ?? null };

    expect(Object.keys(dto).sort()).toEqual([
      'airDate',
      'file',
      'hasFile',
      'id',
      'monitored',
      'number',
      'season',
      'seriesId',
      'title',
    ]);
    expect(Object.keys(fileDto).sort()).toEqual([
      'episodeId',
      'id',
      'importedAt',
      'path',
      'quality',
      'releaseGroup',
      'size',
    ]);
    expect(back.file?.path).toBe(file.path);
    expect(back.hasFile).toBe(true);
  });

  it('Release extends ScoredRelease with the persisted search row', () => {
    const dto: ReleaseDTO = release;
    const back: Release = dto;

    expect(back.score).toBe(scored.score);
    expect(back.verdict).toBe('accepted');
    expect(back.rejectedReason).toBeNull();
    expect(back.reasons).toEqual(scored.reasons);
    expect(Object.keys(release).sort()).toEqual(
      [
        'category',
        'fetchedAt',
        'guid',
        'id',
        'indexer',
        'infoHash',
        'parsed',
        'reasons',
        'rejectedReason',
        'score',
        'seeders',
        'seriesId',
        'size',
        'title',
        'verdict',
      ].sort(),
    );
  });

  it('ParsedRelease keeps the T3.3 parser fields', () => {
    expect(Object.keys(parsed).sort()).toEqual([
      'audio',
      'codec',
      'confidence',
      'episodes',
      'group',
      'isBatch',
      'isSeasonPack',
      'resolution',
      'season',
      'source',
      'subs',
      'version',
    ]);
    expect(parsed.subs).toBe<SubtitleVerdict>('ptbr');
    expect(parsed.audio).toEqual(['jpn', 'ptbr']);
  });

  it('QueueItem assigns to QueueItemDTO and serialises the transition history', () => {
    // One direction only: the domain item always carries `transitions`, the DTO may omit it.
    const dto: QueueItemDTO = queueItem;
    const roundTripped = JSON.parse(JSON.stringify(dto)) as QueueItemDTO;

    expect(Object.keys(roundTripped).sort()).toEqual([
      'attempts',
      'createdAt',
      'episodes',
      'id',
      'infoHash',
      'lastError',
      'magnet',
      'releaseId',
      'season',
      'seriesId',
      'state',
      'torrentUrl',
      'transitions',
      'updatedAt',
    ]);
    expect(roundTripped.transitions).toEqual([
      { from: 'queued', to: 'published', eventId: 7, at: CREATED_AT },
    ]);
  });
});
