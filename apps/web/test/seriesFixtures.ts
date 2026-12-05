import type {
  EpisodeDTO,
  QueueItemDTO,
  QueuePhase,
  QueueState,
  SeriesDetailDTO,
  SeriesRelationDTO,
  TorrentProgressDTO,
} from '../src/api/types';

/**
 * Factories for the series screen's specs.
 *
 * The screen's units take whole API payloads (`SeriesDetailDTO`, `EpisodeDTO`, `QueueItemDTO`), so
 * a spec that asserts one rule would otherwise carry forty lines of fixture. These build the same
 * payload the api sends for `Yagate Kimi ni Naru` — one tracked season, no airing status — and take
 * the one field a case is about. It lives outside `src/` because only specs import it: keeping it
 * beside them under `src/` made a test factory count as production source for the quality caps.
 */
/** The phase the api derives from a row's state (`queuePhaseOf`): `published` still waits as `queued`. */
const PHASE_OF: Readonly<Record<QueueState, QueuePhase>> = {
  queued: 'queued',
  published: 'queued',
  downloading: 'downloading',
  importing: 'importing',
  imported: 'imported',
  failed: 'failed',
  cancelled: 'cancelled',
  swapped: 'swapped',
};

/** The phase the api derives from a row's state: `published` still waits as `queued`. */
const phaseOf = (state: QueueState | undefined): QueuePhase => PHASE_OF[state ?? 'downloading'];

export const seriesFixture = (overrides: Partial<SeriesDetailDTO> = {}): SeriesDetailDTO => ({
  id: 7,
  anilistId: 104103,
  malId: 114417,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: 'やがて君になる',
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  season: 1,
  rootFolder: '/animes',
  monitored: true,
  autoDownload: true,
  airingStatus: null,
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  coverImage: null,
  bannerImage: null,
  genres: [],
  description: null,
  descriptionPt: null,
  studios: [],
  averageScore: null,
  createdAt: '2026-10-30T03:00:00.000Z',
  episodes: [],
  relations: [],
  ...overrides,
});

export const episodeFixture = (overrides: Partial<EpisodeDTO> = {}): EpisodeDTO => ({
  id: 101,
  seriesId: 7,
  season: 1,
  number: 1,
  title: null,
  airDate: null,
  monitored: true,
  hasFile: false,
  watched: false,
  progress: null,
  thumbUrl: null,
  aired: true,
  file: null,
  status: 'ready',
  download: null,
  pack: null,
  synthetic: false,
  ...overrides,
});

export const relationFixture = (overrides: Partial<SeriesRelationDTO> = {}): SeriesRelationDTO => ({
  relationType: 'SEQUEL',
  anilistId: 2001,
  titleRomaji: 'Bloom Into You 2',
  titleEnglish: null,
  format: 'TV',
  year: 2019,
  coverImage: null,
  trackedSeriesId: null,
  ...overrides,
});

export const queueRowFixture = (overrides: Partial<QueueItemDTO> = {}): QueueItemDTO => ({
  id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  seriesId: 7,
  releaseId: 420,
  season: 1,
  episodes: [2],
  state: 'downloading',
  attempts: 0,
  lastError: null,
  createdAt: '2026-10-30T03:00:00.000Z',
  updatedAt: '2026-10-30T03:00:00.000Z',
  series: { id: 7, title: 'Yagate Kimi ni Naru' },
  source: {
    indexer: 'nyaa',
    title: 'Yagate Kimi ni Naru - 02 [1080p]',
    pageUrl: null,
    infoHash: 'ABCDEF0123456789',
    size: 1_500_000_000,
    category: '1_2',
  },
  timeline: [],
  files: [],
  removedEpisodes: [],
  translation: null,
  prepareError: null,
  downloadRemovedAt: null,
  pausedAt: null,
  queuePriority: 0,
  jumpedAt: null,
  chainId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  swap: null,
  phase: phaseOf(overrides.state),
  ...overrides,
  // The api derives the phase from the state; a case that overrides one must move the other too.
});

export const torrentSampleFixture = (
  overrides: Partial<TorrentProgressDTO> = {},
): TorrentProgressDTO => ({
  infoHash: 'abcdef0123456789',
  name: 'Yagate',
  percent: 42.4,
  rateDownload: 100,
  rateUpload: 2,
  etaSeconds: 60,
  status: 4,
  leftBytes: 100,
  totalBytes: 1_500_000_000,
  downloadedBytes: 600_000_000,
  downloadDir: '/downloads',
  error: 0,
  errorString: '',
  ...overrides,
});
