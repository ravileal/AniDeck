import { titleInitials, titleMetaLabel } from '../../api/series';
import type { SeriesDetailDTO, SeriesRelationDTO } from '../../api/types';
import {
  airingLabelFor,
  airingToneFor,
  isFinishedAiring,
  nextEpisodeLabel,
  orderedRelations,
} from './labels';
import type { AiringTone } from './labels';

/**
 * Everything the header card prints about a series, derived once (T26.3, T41).
 *
 * The component that paints it gets no rules and no `if`s about the data: a film says `Filme`
 * instead of `Temporada N`, an unknown airing status draws no badge, a blank description falls back
 * to the original, and the season line carries the scheduled episode only when the api knows one.
 */
export interface SeriesHeaderFacts {
  synonyms: string[];
  /** PT-BR first, original as the fallback: a row the translator never reached still prints one. */
  synopsis: string;
  relations: SeriesRelationDTO[];
  /** `Temporada 1` or `Filme`; the badge already says the airing status, so this never repeats it. */
  seasonLine: string;
  airingLabel: string | null;
  airingTone: AiringTone;
  finished: boolean;
  /** `TV · 2018 · 13 episódios` — the spelled-out meta line, not the gallery's short form. */
  metaLabel: string;
  /** The cover's fallback: two letters, so a series without art still reads as itself. */
  initials: string;
}

export const seriesHeaderFacts = (series: SeriesDetailDTO): SeriesHeaderFacts => {
  const nextEpisode = nextEpisodeLabel(series);
  const seasonLabel = series.format === 'MOVIE' ? 'Filme' : `Temporada ${series.season}`;
  return {
    synonyms: series.synonyms.filter((synonym) => synonym.trim() !== ''),
    synopsis:
      (series.descriptionPt ?? '').trim() !== ''
        ? (series.descriptionPt ?? '')
        : (series.description ?? ''),
    relations: orderedRelations(series.relations),
    seasonLine: nextEpisode === null ? seasonLabel : `${seasonLabel} · ${nextEpisode}`,
    airingLabel: airingLabelFor(series.airingStatus),
    airingTone: airingToneFor(series.airingStatus),
    finished: isFinishedAiring(series.airingStatus),
    metaLabel: titleMetaLabel(series),
    initials: titleInitials(series.titleRomaji),
  };
};
