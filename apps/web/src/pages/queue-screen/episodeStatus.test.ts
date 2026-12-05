import { describe, expect, it } from 'vitest';
import type { EpisodeDTO } from '../../api/types';
import { episodeStatusLabel, episodeStatusTone } from './episodeStatus';

/**
 * The status cell's words vs the download client's evidence.
 *
 * The measured defect (owned by the owner of the install): series 3 had E1 and E5 on disk and one
 * `published` queue row covering E2–E12 whose infohash Transmission did not hold. The api derived
 * `status: 'downloading'` for those nine rows, and the table printed "Baixando" over an idle queue
 * for as long as the row sat there. `status` answers "a queue row covers this episode", not "bytes
 * are moving" — only the client's sample may claim the second.
 */

const episode = (overrides: Partial<EpisodeDTO> = {}): EpisodeDTO => ({
  id: 21,
  seriesId: 3,
  season: 1,
  number: 2,
  title: null,
  airDate: '2026-06-03T00:00:00.000Z',
  monitored: true,
  hasFile: false,
  watched: false,
  file: null,
  status: 'downloading',
  aired: true,
  download: {
    queueItemId: '2a8b12cd-f64b-42ac-b8ec-af698fe04c9f',
    state: 'published',
    infoHash: '7345fecf5768f2065ba59ce92f5c131345c2ea11',
    phase: 'downloading',
    prepareError: null,
    lastError: null,
  },
  pack: null,
  synthetic: false,
  progress: null,
  thumbUrl: null,
  playback: { state: 'no_file', reason: null },
  ...overrides,
});

describe('episodeStatusLabel — the download state alone cannot say Baixando', () => {
  it('prints no word while the client reports a rate — the download button carries the %', () => {
    // T85: a proven transfer is drawn, not spelled. The badge is empty; the download button's
    // border and the `42%` inside it are the whole statement, and `data-download-progress` proves it.
    expect(episodeStatusLabel(episode(), false, { kind: 'moving', percent: 42 })).toBe('');
    expect(episodeStatusLabel(episode(), false, { kind: 'moving', percent: 42 })).not.toContain(
      'Baixando',
    );
  });

  it('keeps the pack position while the client reports a rate', () => {
    const pack = episode({ pack: { position: 2, total: 3 } });
    expect(episodeStatusLabel(pack, false, { kind: 'moving', percent: 42 })).toBe('2 de 3');
    // A pack position is not a download: a stopped torrent reads as the stop, not as "2 de 3".
    expect(episodeStatusLabel(pack, false, { kind: 'stalled', percent: 42 })).toBe(
      'Não está baixando · parado em 42%',
    );
  });

  it('does not say Baixando when the client does not hold the torrent', () => {
    expect(episodeStatusLabel(episode(), false, { kind: 'absent', percent: null })).toBe(
      'Não está baixando · o torrent não está no cliente',
    );
  });

  it('does not say Baixando when the torrent is parked', () => {
    expect(episodeStatusLabel(episode(), false, { kind: 'stalled', percent: 42 })).toBe(
      'Não está baixando · parado em 42%',
    );
  });

  it('says the transfer finished when every byte arrived and no file did', () => {
    expect(episodeStatusLabel(episode(), false, { kind: 'arrived', percent: 100 })).toBe(
      'Download concluído · aguardando importação',
    );
  });

  it('says nobody confirmed it when no sample exists', () => {
    expect(episodeStatusLabel(episode(), false, { kind: 'undetermined', percent: null })).toBe(
      'Sem confirmação do cliente de download',
    );
  });

  it('keeps the api word when no verdict was computed at all', () => {
    // No stream, no evidence: the cell is not the place to invent one either way.
    expect(episodeStatusLabel(episode())).toBe('Baixando');
  });

  it('leaves a row without a download alone', () => {
    expect(episodeStatusLabel(episode({ status: 'ready', download: null }))).toBe(
      'Pronto para baixar',
    );
    expect(
      episodeStatusLabel(episode({ status: 'imported', hasFile: true }), false, {
        kind: 'settled',
        percent: null,
      }),
    ).toBe('Baixado');
  });
});

describe('future rows never promise a launch without a date', () => {
  it('says Lançamento futuro only when the row carries a date', () => {
    const dated = episode({
      status: 'upcoming',
      aired: false,
      airDate: '2026-03-12T14:00:00.000Z',
    });
    expect(episodeStatusLabel(dated, false)).toBe('Lançamento futuro');
  });

  it('says the date is unknown when the future row has none', () => {
    // Series 20's E01/E02: `untracked`, not aired, no date from any source.
    const undated = episode({ status: 'untracked', aired: false, airDate: null });
    expect(episodeStatusLabel(undated, false)).toBe('Lançamento sem data');
    expect(episodeStatusLabel(undated, false)).not.toBe('Lançamento futuro');
    // An unparseable value is not a date either.
    expect(
      episodeStatusLabel(episode({ status: 'upcoming', aired: false, airDate: ' ' }), false),
    ).toBe('Lançamento sem data');
  });

  it('leaves an aired row of a closed series alone', () => {
    const aired = episode({ status: 'untracked', aired: false, airDate: null });
    expect(episodeStatusLabel(aired, true)).toBe('Pronto para baixar');
  });
});

describe('episodeStatusTone', () => {
  it('warns on a transfer nobody confirms and stays informative while it moves', () => {
    expect(episodeStatusTone(episode(), false, { kind: 'moving', percent: 42 })).toBe('info');
    expect(episodeStatusTone(episode(), false, { kind: 'absent', percent: null })).toBe('warning');
    expect(episodeStatusTone(episode(), false, { kind: 'stalled', percent: 42 })).toBe('warning');
    expect(episodeStatusTone(episode(), false, { kind: 'undetermined', percent: null })).toBe(
      'neutral',
    );
  });
});
