import { describe, expect, it } from 'vitest';
import { formatAirDate, showsAirDates } from '../components/airDate';
import type { DownloadAllResultDTO } from '../../api/types';
import { relationFixture as relation, seriesFixture as series } from '../../../test/seriesFixtures';
import {
  AIRING_STATUS_LABELS,
  RELATION_LABELS,
  airingLabelFor,
  airingToneFor,
  downloadAllSummary,
  episodeCountLabel,
  episodesSubtitle,
  formatNextEpisodeAt,
  isFinishedAiring,
  nextEpisodeLabel,
  orderedRelations,
  relationLabel,
  relationTitle,
} from './labels';

/**
 * The sentences of the series screen, without a DOM.
 *
 * These are the rules the header and the table read: an unknown airing status has no badge, an
 * arrow needs a date, a date column never invents a placeholder, and a film says `Filme` instead of
 * an episode number. Each one was previously only observable through a rendered screen.
 */

describe('airing status', () => {
  it('names every status the api can send', () => {
    expect(AIRING_STATUS_LABELS.RELEASING).toBe('Em exibição');
    expect(airingLabelFor('FINISHED')).toBe('Finalizado');
    expect(airingLabelFor('CANCELLED')).toBe('Cancelado');
  });

  it('draws no badge and no colour for an unknown status', () => {
    expect(airingLabelFor(null)).toBeNull();
    expect(airingLabelFor('SOMETHING_NEW')).toBeNull();
    expect(airingToneFor(null)).toBe('neutral');
    expect(airingToneFor('SOMETHING_NEW')).toBe('neutral');
    expect(airingToneFor('RELEASING')).toBe('success');
    expect(airingToneFor('CANCELLED')).toBe('danger');
  });

  it('treats only finished and cancelled as closed', () => {
    expect(isFinishedAiring('FINISHED')).toBe(true);
    expect(isFinishedAiring('CANCELLED')).toBe(true);
    expect(isFinishedAiring('RELEASING')).toBe(false);
    // `null` is "unknown", not "over": a row stored before the column existed keeps its switch.
    expect(isFinishedAiring(null)).toBe(false);
  });
});

describe('dates', () => {
  it('prints the next episode on the api clock, without the comma pt-BR adds', () => {
    expect(formatNextEpisodeAt('2026-11-12T21:00:00.000Z')).toBe('12/11 21:00');
    expect(formatNextEpisodeAt('not a date')).toBe('');
  });

  it('builds the next-episode line only when there is a date to name', () => {
    const releasing = series({
      airingStatus: 'RELEASING',
      nextEpisodeNumber: 3,
      nextEpisodeAt: '2026-11-12T21:00:00.000Z',
    });
    expect(nextEpisodeLabel(releasing)).toBe('Próximo: E03 em 12/11 21:00');
    expect(nextEpisodeLabel(series({ airingStatus: 'FINISHED' }))).toBeNull();
    expect(nextEpisodeLabel(series({ airingStatus: 'RELEASING' }))).toBeNull();
    expect(
      nextEpisodeLabel(
        series({
          airingStatus: 'RELEASING',
          nextEpisodeNumber: 3,
          nextEpisodeAt: 'not a date',
        }),
      ),
    ).toBeNull();
  });

  it('formats the air date as dd/MM in Japan and leaves the cell empty otherwise', () => {
    // 15:30 UTC on the 5th is 00:30 JST on the 6th: the column reads the Japanese calendar.
    expect(formatAirDate('2018-10-05T15:30:00.000Z')).toBe('06/10');
    expect(formatAirDate('2018-10-05T05:30:00.000Z')).toBe('05/10');
    expect(formatAirDate(null)).toBe('');
    expect(formatAirDate('   ')).toBe('');
    expect(formatAirDate('2018-10-05T15:30:00.000Z')).not.toContain(',');
    expect(formatAirDate('2018-10-05T15:30:00.000Z')).not.toMatch(/\/\d{4}$/);
  });

  it('shows the date column only when some row of the season has a date', () => {
    expect(showsAirDates([])).toBe(false);
    expect(showsAirDates([{ airDate: null }, { airDate: '  ' }, { airDate: 'nope' }])).toBe(false);
    expect(showsAirDates([{ airDate: null }, { airDate: '2016-06-25T17:25:00.000Z' }])).toBe(true);
  });
});

describe('relations', () => {
  it('puts sequels first, then prequels, and drops the rest', () => {
    const prequel = relation({ anilistId: 1, relationType: 'PREQUEL' });
    const second = relation({ anilistId: 2 });
    const third = relation({ anilistId: 3, titleRomaji: 'Third' });
    const other = relation({ anilistId: 4, relationType: 'SIDE_STORY' });

    expect(orderedRelations([prequel, other, second, third]).map((r) => r.anilistId)).toEqual([
      2, 3, 1,
    ]);
  });

  it('caps the list at four rows', () => {
    const many = Array.from({ length: 6 }, (_unused, index) => relation({ anilistId: index + 1 }));
    expect(orderedRelations(many)).toHaveLength(4);
  });

  it('names a relation by romaji, then English, then its AniList id', () => {
    expect(RELATION_LABELS.SEQUEL).toBe('Sequência');
    expect(relationLabel('PREQUEL')).toBe('Predecessora');
    expect(relationLabel('SIDE_STORY')).toBe('SIDE_STORY');
    expect(relationTitle(relation())).toBe('Bloom Into You 2');
    expect(relationTitle(relation({ titleRomaji: ' ', titleEnglish: 'Bloom 2' }))).toBe('Bloom 2');
    expect(relationTitle(relation({ titleRomaji: '', titleEnglish: null }))).toBe('AniList 2001');
  });
});

describe('counts', () => {
  it('summarises the bulk download, naming missing releases only when there are any', () => {
    const clean: DownloadAllResultDTO = {
      seriesId: 7,
      queued: 2,
      skipped: 1,
      episodes: [1, 2],
      failed: [],
    };
    expect(downloadAllSummary(clean)).toBe('2 episódios na fila, 1 ignorados');
    expect(downloadAllSummary({ ...clean, failed: [{ episode: 3, reason: 'no_release' }] })).toBe(
      '2 episódios na fila, 1 ignorados, 1 sem lançamento',
    );
  });

  it('pluralises the count and hides a progress nobody has', () => {
    expect(episodeCountLabel(1)).toBe('1 episódio');
    expect(episodeCountLabel(13)).toBe('13 episódios');
    expect(episodesSubtitle(13, null)).toBe('13 episódios');
    expect(episodesSubtitle(13, '2 de 13 assistidos')).toBe('13 episódios · 2 de 13 assistidos');
  });
});
