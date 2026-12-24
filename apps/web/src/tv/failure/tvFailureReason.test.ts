import { describe, expect, it } from 'vitest';
import { failureCode, failureSentence } from './tvFailureReason';

/**
 * TV failure copy (spec 65): the two pack-coverage reasons print a human sentence for the whole
 * family and never leak the raw code or its episode suffix.
 */

describe('tvFailureReason — pack coverage copy', () => {
  it('translates pack_missing_episode with its episode suffix', () => {
    const sentence = failureSentence('pack_missing_episode:4');

    expect(sentence).toBe('O torrent escolhido não tem o arquivo deste episódio.');
    expect(sentence).not.toContain('pack_missing_episode');
    expect(sentence).not.toContain(':4');
    expect(sentence).not.toContain('4');
  });

  it('translates pack_ambiguous_episode with its episode suffix', () => {
    const sentence = failureSentence('pack_ambiguous_episode:18');

    expect(sentence).toBe('O torrent escolhido tem mais de um arquivo para este episódio.');
    expect(sentence).not.toContain('pack_ambiguous_episode');
    expect(sentence).not.toContain(':18');
    expect(sentence).not.toContain('18');
  });

  it('keeps the raw code intact for failureCode', () => {
    expect(failureCode('pack_missing_episode:4')).toBe('pack_missing_episode:4');
    expect(failureCode('pack_ambiguous_episode:18')).toBe('pack_ambiguous_episode:18');
  });

  it('quotes an unknown reason instead of inventing a sentence', () => {
    const sentence = failureSentence('some_new_reason:2');

    expect(sentence).toContain('some_new_reason:2');
    expect(sentence).not.toContain('O torrent escolhido');
  });
});
