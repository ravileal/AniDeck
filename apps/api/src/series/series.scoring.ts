import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  DEFAULT_SCORE_PROFILE,
  ScoreProfileValidationError,
  compareScoredReleases,
  mergeScoreProfile,
  scoreRelease,
  validateScoreProfile,
} from '@ravileal/anime-tracker-indexers';
import type {
  IndexerId,
  ParsedRelease,
  RawRelease,
  ScoringWeights,
  SeriesScoreProfile,
} from '@ravileal/anime-tracker-indexers';
import { RELEASE_REPOSITORY, SERIES_REPOSITORY } from '../db/nest.providers.js';
import type { ReleaseRepository, SeriesRepository } from '../db/ports.js';
import type { Release, Series } from '../db/types.js';
import type {
  ScoringAttributeGroup,
  ScoringAttributeValue,
  ScoringDto,
  ScoringPreviewDto,
  ScoringPreviewRow,
  ScoringProfilePatch,
} from './series.scoring.dto.js';

/** `GET/PATCH/POST /api/v1/series/:id/scoring` (task T9.11). */
const MAX_PREVIEW_ROWS = 20;

const LIST_KEYS = ['required', 'preferred', 'rejected', 'aliases', 'preferredGroups'] as const;

const GIB = 1024 ** 3;

interface ReleaseParsedShape {
  readonly resolution?: unknown;
  readonly codec?: unknown;
  readonly source?: unknown;
  readonly group?: unknown;
  readonly subs?: unknown;
  readonly trusted?: unknown;
}

/**
 * The rules screen's data source.
 *
 * Reads are database-only (stored `releases` rows, never an indexer call), mirroring the coverage
 * endpoint. Writes validate through `validateScoreProfile` so an invalid body answers 400 with every
 * problem at once and persists nothing. The effective profile is always defaults + stored, with the
 * weights merged key by key.
 */
@Injectable()
export class SeriesScoringService {
  constructor(
    @Inject(SERIES_REPOSITORY) private readonly seriesRepo: SeriesRepository,
    @Inject(RELEASE_REPOSITORY) private readonly releaseRepo: ReleaseRepository,
  ) {}

  async get(seriesId: number): Promise<ScoringDto> {
    const series = await this.findSeriesOrThrow(seriesId);
    const releases = await this.releaseRepo.listBySeries(seriesId);
    return this.toDto(series, releases);
  }

  /**
   * PATCH semantics: only the keys present in the body change, and a partial `weights` object only
   * changes the weights it names. A body that deep-equals the defaults stores `NULL` (the reset).
   */
  async patch(seriesId: number, body: unknown): Promise<ScoringDto> {
    const series = await this.findSeriesOrThrow(seriesId);
    const patch = toProfilePatch(body);
    const next = mergeScoreProfile(effectiveProfile(series), patch);
    const stored = profilesEqual(next, DEFAULT_SCORE_PROFILE) ? null : next;

    const updated = await this.seriesRepo.update(seriesId, { scoreProfile: stored });
    if (updated === null) throw new NotFoundException({ error: 'not_found' });

    const releases = await this.releaseRepo.listBySeries(seriesId);
    return this.toDto(updated, releases);
  }

  /**
   * Re-scores the series' stored releases with a candidate profile and persists nothing. The
   * optional season/episode is the same context the release pipeline uses, so a preview agrees with
   * what a refresh would store.
   */
  async preview(
    seriesId: number,
    body: unknown,
    options: { season?: number; episode?: number } = {},
  ): Promise<ScoringPreviewDto> {
    const series = await this.findSeriesOrThrow(seriesId);
    const candidate = mergeScoreProfile(effectiveProfile(series), toProfilePatch(body));
    const releases = await this.releaseRepo.listBySeries(seriesId);

    const rescored = releases.map((release) => {
      const parsed = release.parsed as unknown as ParsedRelease;
      const scored = scoreRelease(parsed, toRawRelease(release), candidate, {
        season: options.season,
        episode: options.episode,
      });
      return { release, parsed, scored };
    });

    const changedScore = rescored.filter(
      (entry) => entry.scored.score !== entry.release.score,
    ).length;
    const changedVerdict = rescored.filter(
      (entry) => entry.scored.verdict !== entry.release.verdict,
    ).length;

    const rows: ScoringPreviewRow[] = [...rescored]
      .sort((left, right) => compareScoredReleases(left.scored, right.scored))
      .slice(0, MAX_PREVIEW_ROWS)
      .map((entry) => ({
        id: entry.release.id,
        title: entry.release.title,
        oldScore: entry.release.score,
        newScore: entry.scored.score,
        oldVerdict: entry.release.verdict,
        newVerdict: entry.scored.verdict,
        reasons: entry.scored.reasons,
      }));

    return {
      releaseCount: releases.length,
      changedScore,
      changedVerdict,
      rows,
    };
  }

  private toDto(series: Series, releases: Release[]): ScoringDto {
    const profile = effectiveProfile(series);
    return {
      seriesId: series.id,
      profile,
      defaults: mergeScoreProfile(DEFAULT_SCORE_PROFILE, {}),
      stored: series.scoreProfile !== null,
      attributes: buildAttributes(profile, releases),
      releaseCount: releases.length,
    };
  }

  private async findSeriesOrThrow(id: number): Promise<Series> {
    const series = await this.seriesRepo.findById(id);
    if (series === null) throw new NotFoundException({ error: 'not_found' });
    return series;
  }
}

/** `NULL` means defaults; a stored profile still wins over them key by key. */
const effectiveProfile = (series: Series): SeriesScoreProfile =>
  series.scoreProfile === null
    ? mergeScoreProfile(DEFAULT_SCORE_PROFILE, {})
    : mergeScoreProfile(DEFAULT_SCORE_PROFILE, series.scoreProfile);

/** Deep comparison of two complete profiles; key order is stable by construction. */
const profilesEqual = (left: SeriesScoreProfile, right: SeriesScoreProfile): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

/**
 * Validate an untrusted body, then reduce it to the keys it actually names. Validation happens
 * before the reduction so `validateScoreProfile` still reports every problem at once (400).
 */
const toProfilePatch = (body: unknown): ScoringProfilePatch => {
  let validated: SeriesScoreProfile;
  try {
    validated = validateScoreProfile(body);
  } catch (error) {
    if (!(error instanceof ScoreProfileValidationError)) throw error;
    throw new BadRequestException({
      error: 'invalid_score_profile',
      message: error.errors,
      errors: error.errors,
    });
  }

  const record = body as Record<string, unknown>;
  const patch: ScoringProfilePatch = {};
  for (const key of LIST_KEYS) {
    if (key in record) patch[key] = validated[key];
  }
  if ('preferPtbr' in record) patch.preferPtbr = validated.preferPtbr;
  if ('maxSizeGb' in record) patch.maxSizeGb = validated.maxSizeGb;
  if ('weights' in record) {
    const supplied = record['weights'];
    if (typeof supplied === 'object' && supplied !== null && !Array.isArray(supplied)) {
      const weights: Partial<ScoringWeights> = {};
      for (const key of Object.keys(supplied)) {
        const weightKey = key as keyof ScoringWeights;
        weights[weightKey] = validated.weights[weightKey];
      }
      patch.weights = weights;
    }
  }
  return patch;
};

/** Rebuild the `RawRelease` the scorer needs from a stored row (trusted flag included if stored). */
const toRawRelease = (release: Release): RawRelease => {
  const parsed = release.parsed as ReleaseParsedShape;
  return {
    indexer: release.indexer as IndexerId,
    title: release.title,
    guid: release.guid,
    link: '',
    torrentUrl: null,
    infoHash: release.infoHash,
    size: release.size,
    seeders: release.seeders,
    leechers: null,
    category: release.category,
    trusted: parsed.trusted === true,
    publishedAt: release.publishedAt === null ? null : new Date(release.publishedAt),
    raw: {},
  };
};

const SUBTITLE_VALUES: readonly { value: string; label: string; key: keyof ScoringWeights }[] = [
  { value: 'ptbr', label: 'PT-BR', key: 'subsPtbr' },
  { value: 'multi', label: 'Multi', key: 'subsMulti' },
  { value: 'unknown', label: 'Desconhecido', key: 'subsUnknown' },
  { value: 'raw', label: 'Raw', key: 'subsRaw' },
  { value: 'eng', label: 'Inglês', key: 'subsEng' },
];

const RESOLUTION_VALUES: readonly { value: string; label: string; key: keyof ScoringWeights }[] = [
  { value: '2160p', label: '2160p', key: 'res2160p' },
  { value: '1080p', label: '1080p', key: 'res1080p' },
  { value: '720p', label: '720p', key: 'res720p' },
  { value: '480p', label: '480p', key: 'res480p' },
];

const CODEC_VALUES: readonly { value: string; label: string; key: keyof ScoringWeights }[] = [
  { value: 'av1', label: 'AV1', key: 'codecAv1' },
  { value: 'h265', label: 'H.265', key: 'codecH265' },
  { value: 'h264', label: 'H.264', key: 'codecH264' },
];

const SOURCE_VALUES: readonly { value: string; label: string; key: keyof ScoringWeights }[] = [
  { value: 'BD', label: 'Blu-ray', key: 'sourceBd' },
  { value: 'WEB', label: 'WEB', key: 'sourceWeb' },
  { value: 'TV', label: 'TV', key: 'sourceTv' },
  { value: 'DVD', label: 'DVD', key: 'sourceDvd' },
];

const SEEDER_VALUES: readonly { value: string; label: string; key: keyof ScoringWeights | null }[] =
  [
    { value: '50', label: '50 ou mais', key: 'seeders50' },
    { value: '10', label: '10 ou mais', key: 'seeders10' },
    { value: '1', label: '1 ou mais', key: 'seeders1' },
    { value: '0', label: 'Nenhum', key: null },
  ];

const TRUSTED_VALUES: readonly {
  value: string;
  label: string;
  key: keyof ScoringWeights | null;
}[] = [
  { value: 'true', label: 'Indexer confiável', key: 'trusted' },
  { value: 'false', label: 'Sem selo de confiança', key: null },
];

const CATEGORY_VALUES: readonly {
  value: string;
  label: string;
  key: keyof ScoringWeights | null;
}[] = [
  { value: 'non_english', label: 'Legendado (não-inglês)', key: 'categoryNonEnglish' },
  { value: 'english', label: 'Inglês', key: 'categoryEnglish' },
  { value: 'none', label: 'Sem categoria', key: null },
];

const SIZE_VALUES: readonly {
  value: string;
  label: string;
  key: keyof ScoringWeights | null;
}[] = [
  { value: 'within', label: 'Dentro do limite', key: 'sizeWithinLimit' },
  { value: 'over', label: 'Acima do limite', key: 'sizeOverLimit' },
];

const categoryLanguage = (category: string | null): string => {
  if (category === null) return 'none';
  if (/non[-_ ]?english/i.test(category)) return 'non_english';
  if (/english/i.test(category)) return 'english';
  return 'none';
};

const seederBucket = (seeders: number): string => {
  if (seeders >= 50) return '50';
  if (seeders >= 10) return '10';
  if (seeders >= 1) return '1';
  return '0';
};

const weightOf = (weights: ScoringWeights, key: keyof ScoringWeights | null): number =>
  key === null ? 0 : weights[key];

const valuesFrom = (
  counts: ReadonlyMap<string, number>,
  definitions: readonly { value: string; label: string; key: keyof ScoringWeights | null }[],
  weights: ScoringWeights,
): ScoringAttributeValue[] =>
  definitions.map((definition) => ({
    value: definition.value,
    label: definition.label,
    count: counts.get(definition.value) ?? 0,
    weight: weightOf(weights, definition.key),
  }));

/**
 * Count what the stored releases actually carry, one group per scorer signal. Fixed groups list
 * every possible value (zero counts included, per the screen requirement); the release group is
 * dynamic and lists the groups that appear in the rows.
 */
export const buildAttributes = (
  profile: SeriesScoreProfile,
  releases: readonly Release[],
): ScoringAttributeGroup[] => {
  const subs = new Map<string, number>();
  const resolution = new Map<string, number>();
  const codec = new Map<string, number>();
  const source = new Map<string, number>();
  const seeders = new Map<string, number>();
  const trusted = new Map<string, number>();
  const category = new Map<string, number>();
  const size = new Map<string, number>();
  const groups = new Map<string, number>();

  const bump = (map: Map<string, number>, key: string): void => {
    map.set(key, (map.get(key) ?? 0) + 1);
  };

  for (const release of releases) {
    const parsed = release.parsed as ReleaseParsedShape;
    if (typeof parsed.subs === 'string') bump(subs, parsed.subs);
    if (typeof parsed.resolution === 'string') bump(resolution, parsed.resolution);
    if (typeof parsed.codec === 'string') bump(codec, parsed.codec);
    if (typeof parsed.source === 'string') bump(source, parsed.source);
    bump(seeders, seederBucket(release.seeders));
    bump(trusted, parsed.trusted === true ? 'true' : 'false');
    bump(category, categoryLanguage(release.category));
    if (profile.maxSizeGb !== undefined && release.size > 0) {
      bump(size, release.size <= profile.maxSizeGb * GIB ? 'within' : 'over');
    }
    if (typeof parsed.group === 'string' && parsed.group.trim() !== '') {
      bump(groups, parsed.group);
    }
  }

  const preferred = new Set(profile.preferredGroups.map((group) => group.toLowerCase()));
  const groupValues: ScoringAttributeValue[] = [...groups.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([value, count]) => ({
      value,
      label: value,
      count,
      weight: preferred.has(value.toLowerCase()) ? profile.weights.preferredGroup : 0,
    }));

  return [
    { key: 'subs', label: 'Legendas', values: valuesFrom(subs, SUBTITLE_VALUES, profile.weights) },
    {
      key: 'resolution',
      label: 'Resolução',
      values: valuesFrom(resolution, RESOLUTION_VALUES, profile.weights),
    },
    { key: 'codec', label: 'Codec', values: valuesFrom(codec, CODEC_VALUES, profile.weights) },
    { key: 'source', label: 'Fonte', values: valuesFrom(source, SOURCE_VALUES, profile.weights) },
    {
      key: 'seeders',
      label: 'Seeders',
      values: valuesFrom(seeders, SEEDER_VALUES, profile.weights),
    },
    {
      key: 'trusted',
      label: 'Confiança do indexer',
      values: valuesFrom(trusted, TRUSTED_VALUES, profile.weights),
    },
    {
      key: 'category',
      label: 'Categoria',
      values: valuesFrom(category, CATEGORY_VALUES, profile.weights),
    },
    { key: 'size', label: 'Tamanho', values: valuesFrom(size, SIZE_VALUES, profile.weights) },
    { key: 'group', label: 'Grupo de lançamento', values: groupValues },
  ];
};
