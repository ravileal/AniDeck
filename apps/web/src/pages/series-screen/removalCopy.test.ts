import { describe, expect, it } from 'vitest';
import {
  removalBlockerMessage,
  removalFailedNotice,
  removalUnsettledNotice,
  settlementBlockerMessage,
} from './removalCopy';

/**
 * The exact words of a removal that did not finish (T54/T64/T67).
 *
 * The page used to build these sentences inside a nested ternary in the delete flow; a wrong branch
 * there is a toast that lies about why the file is still there. Here each reason is one assertable
 * sentence.
 */

describe('removal copy', () => {
  it('names each blocker the api can answer', () => {
    expect(removalBlockerMessage('file_still_there')).toContain('ainda reporta o arquivo');
    expect(removalBlockerMessage('progress_still_there')).toContain('progresso');
    expect(removalBlockerMessage('player_still_plays')).toContain('player ainda consegue');
    expect(removalBlockerMessage('unanswered')).toContain('não respondeu');
  });

  it('keeps only the file reason specific after the settlement read', () => {
    // The settlement retries everything but the file: a removal whose file is still reported is
    // final, the rest is silence from the api and says so.
    expect(settlementBlockerMessage('file_still_there')).toBe(
      removalBlockerMessage('file_still_there'),
    );
    expect(settlementBlockerMessage('progress_still_there')).toBe(
      removalBlockerMessage('unanswered'),
    );
    expect(settlementBlockerMessage(null)).toBe(removalBlockerMessage('unanswered'));
  });

  it('builds the toast both failures raise', () => {
    expect(removalFailedNotice('player_still_plays')).toEqual({
      title: 'A remoção não terminou',
      description: removalBlockerMessage('player_still_plays'),
      tone: 'danger',
    });
    expect(removalUnsettledNotice('file_still_there')).toEqual({
      title: 'A remoção não terminou',
      description: removalBlockerMessage('file_still_there'),
      tone: 'danger',
    });
  });
});
