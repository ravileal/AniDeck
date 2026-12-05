import { describe, expect, it } from 'vitest';
import type { EpisodeDTO } from '../../api/types';
import { failureCode, failureSentence } from './failureReason';

/**
 * The failure modal's sentence is the **api's** reason (T85).
 *
 * The defect this pins: a mapper that answers a generic "não foi possível concluir" for a code it
 * does not know throws away the only fact the api sent. An unmapped reason is quoted instead, and a
 * reason the api never sent is said out loud — never guessed.
 */

const episode = (overrides: Partial<EpisodeDTO> = {}): EpisodeDTO => ({
  id: 21,
  seriesId: 3,
  season: 1,
  number: 4,
  title: null,
  airDate: '2026-06-03T00:00:00.000Z',
  monitored: true,
  hasFile: false,
  watched: false,
  file: null,
  status: 'failed',
  aired: true,
  download: null,
  pack: null,
  synthetic: false,
  progress: null,
  thumbUrl: null,
  playback: { state: 'no_file', reason: null },
  ...overrides,
});

describe('failureSentence', () => {
  it('translates the download reasons the api sends', () => {
    expect(failureSentence('no_healthy_peers')).toContain('Nenhum par saudável');
    expect(failureSentence('hub_unavailable')).toContain('event hub');
    expect(failureSentence('import_failed')).toContain('importador');
    expect(failureSentence('file_missing')).toContain('não está mais no disco');
  });

  // T-orphan: the row said "Fila de download" for ever and the modal had nothing to say about it.
  it('explains a torrent the client no longer holds, and says it will not download by itself', () => {
    const sentence = failureSentence('torrent_missing');

    expect(sentence).toBe(
      'O cliente não tem mais este download: ele foi removido por fora e o episódio não vai baixar sozinho.',
    );
    expect(sentence).not.toContain('torrent_missing');
    expect(failureCode('torrent_missing')).toBe('torrent_missing');
  });

  it('quotes a reason it does not know instead of hiding it behind a generic sentence', () => {
    expect(failureSentence('quota_exceeded')).toBe('O servidor informou “quota_exceeded”.');
    expect(failureSentence('quota_exceeded')).not.toBe('Não foi possível concluir esta ação.');
    // A suffixed code still reads through its family (`torrent_swapped:no_peers`).
    expect(failureSentence('torrent_swapped:no_peers')).not.toContain('torrent_swapped');
  });

  it('says the api sent nothing, rather than inventing a cause', () => {
    expect(failureSentence(null)).toBe('O servidor não informou o motivo da falha.');
    expect(failureSentence('   ')).toBe('O servidor não informou o motivo da falha.');
    expect(failureCode(null)).toBeNull();
    expect(failureCode(' no_healthy_peers ')).toBe('no_healthy_peers');
  });
});

describe('the row that feeds the modal', () => {
  it('reads the player probe first, then the download row, then the preparation error', async () => {
    const { episodeFailureReason } = await import('../queue-screen/episodeStatus');
    expect(
      episodeFailureReason(
        episode({ playback: { state: 'player_unavailable', reason: 'player_refused' } }),
      ),
    ).toBe('player_refused');
    expect(
      episodeFailureReason(
        episode({
          download: {
            queueItemId: 'q',
            state: 'failed',
            infoHash: null,
            phase: 'failed',
            prepareError: null,
            lastError: 'no_healthy_peers',
            jumpedAt: null,
          },
        }),
      ),
    ).toBe('no_healthy_peers');
    expect(episodeFailureReason(episode())).toBeNull();
  });
});
