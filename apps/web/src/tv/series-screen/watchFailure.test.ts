import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/client';
import { watchStartNotice } from '../seriesNavigation';
import { watchFailureLine } from './watchFailure';

/**
 * The `POST …/watch` failure as one row line (T53): the shared table's title on the row and its
 * reason under it — never a blanket sentence that hides a blocklist or a busy queue.
 */

describe('watchFailureLine', () => {
  it('prints the shared table’s title and its reason, keyed to the row that asked', () => {
    const line = watchFailureLine(
      'S04E02',
      new ApiError(409, 'episode_not_monitored', 'não monitorado'),
    );
    const notice = watchStartNotice(409, 'episode_not_monitored', 'não monitorado');
    expect(line).toEqual({
      key: 'S04E02',
      phase: 'error',
      message: notice.title,
      detail: notice.description,
    });
    expect(line.message).not.toBe('');
  });

  it('names a blocklisted release instead of blaming the queue', () => {
    const line = watchFailureLine('S04E01', new ApiError(409, 'release_blocklisted', 'blocklist'));
    expect(line.message).toBe(watchStartNotice(409, 'release_blocklisted', 'blocklist').title);
  });

  it('answers a transport failure with the table’s generic sentence, not a crash', () => {
    const line = watchFailureLine('S01E01', new Error('rede caiu'));
    expect(line.key).toBe('S01E01');
    expect(line.phase).toBe('error');
    expect(typeof line.message).toBe('string');
    expect(line.message.length).toBeGreaterThan(0);
  });
});
