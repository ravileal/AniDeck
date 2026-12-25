import { describe, expect, it } from 'vitest';
import type { PlayerSubtitleInfo, PlayerSubtitleTrack } from './player.port.js';
import {
  chosenTrack,
  isPortugueseTrack,
  isTranslationDone,
  noSubtitle,
  subtitleFromInfo,
  translationRevision,
  translationTerminal,
} from './player.subtitles.js';

/**
 * The track predicate and the synthesized tracks: the rule that decides which stream the player must
 * start on. A `por`-tagged or `und`/“Português” track has to win — the bare prefix test used to send
 * the player to the first (English) track.
 */
const track = (overrides: Partial<PlayerSubtitleTrack> = {}): PlayerSubtitleTrack => ({
  index: 0,
  lang: 'en',
  title: 'English',
  text: true,
  ...overrides,
});

const info = (tracks: PlayerSubtitleTrack[], overrides: Partial<PlayerSubtitleInfo> = {}) => ({
  tracks,
  ptbr: true,
  source: 'embedded' as const,
  ...overrides,
});

describe('isPortugueseTrack', () => {
  it('accepts the whole-token language tags the engine accepts', () => {
    for (const lang of ['pt', 'pt-BR', 'por', 'pob', 'pb', 'bra']) {
      expect(isPortugueseTrack(track({ lang, title: '' }))).toBe(true);
    }
  });

  it('accepts an unnamed language when the title says Português or Brazilian', () => {
    expect(isPortugueseTrack(track({ lang: 'und', title: 'Português' }))).toBe(true);
    expect(isPortugueseTrack(track({ lang: 'und', title: 'Brazilian Portuguese' }))).toBe(true);
  });

  it('rejects a near-miss tag and an English track', () => {
    expect(isPortugueseTrack(track({ lang: 'eng', title: 'English' }))).toBe(false);
    expect(isPortugueseTrack(track({ lang: 'ptx', title: '' }))).toBe(false);
  });
});

describe('chosenTrack', () => {
  it('picks the Portuguese track the engine marked default, else the first one', () => {
    const first = track({ index: 4, lang: 'por', title: 'Português' });
    const marked = track({ index: 9, lang: 'pt-BR', title: 'Brasileiro', default: true });
    const chosen = chosenTrack(info([track({ index: 1 }), first, marked]), 'embedded');
    expect(chosen).toMatchObject({ ordinal: 2, index: 9, lang: 'pt-BR', source: 'embedded' });
  });

  it('falls back to the engine default ordinal when no Portuguese track matches', () => {
    const english = track({ index: 3, lang: 'en', title: 'English' });
    const chosen = chosenTrack(
      info([english], { defaultOrdinal: 0, defaultLang: 'en' }),
      'translated',
    );
    expect(chosen).toMatchObject({ ordinal: 0, index: 3, source: 'translated' });
  });

  it('answers null with no track to name', () => {
    expect(chosenTrack(info([]), 'embedded')).toBeNull();
  });
});

describe('subtitleFromInfo', () => {
  it('serves the embedded verdict with the chosen track', () => {
    const answer = subtitleFromInfo(info([track({ lang: 'pt', title: 'Português' })]));
    expect(answer).toMatchObject({ state: 'ptbr', source: 'embedded', translated: false });
    expect(answer.track?.lang).toBe('pt');
  });

  it('answers the empty subtitle — with every T41 field present — when there is no pt-BR track', () => {
    expect(subtitleFromInfo(info([], { ptbr: false }))).toEqual(noSubtitle());
    expect(noSubtitle()).toEqual({ state: 'none', source: 'none', translated: false, track: null });
  });
});

describe('isTranslationDone', () => {
  it('accepts ok and done in any case, and nothing else', () => {
    expect(isTranslationDone({ status: 'ok' })).toBe(true);
    expect(isTranslationDone({ status: ' DONE ' })).toBe(true);
    expect(isTranslationDone({ status: 'pending' })).toBe(false);
    expect(isTranslationDone({ status: 'failed' })).toBe(false);
    expect(isTranslationDone(null)).toBe(false);
  });
});

describe('translationTerminal', () => {
  it('recognizes the two terminal skipped reasons and their legacy prefixes', () => {
    expect(translationTerminal({ status: 'skipped', reason: 'no_translatable_subtitle' })).toBe(
      'no_translatable_subtitle',
    );
    expect(
      translationTerminal({
        status: 'skipped',
        reason: 'no_translatable_subtitle: only image tracks',
      }),
    ).toBe('no_translatable_subtitle');
    expect(translationTerminal({ status: 'skipped', reason: 'sem subtitle EN: nenhuma' })).toBe(
      'no_translatable_subtitle',
    );
    expect(translationTerminal({ status: 'skipped', reason: 'has_pt' })).toBe('has_pt');
    expect(translationTerminal({ status: 'skipped', reason: 'ja tem PT: por' })).toBe('has_pt');
  });

  it('does not treat other statuses or non-terminal reasons as terminal', () => {
    expect(translationTerminal({ status: 'skipped', reason: 'original_replaced' })).toBeNull();
    expect(translationTerminal({ status: 'skipped', reason: 'outro motivo' })).toBeNull();
    expect(
      translationTerminal({ status: 'failure', reason: 'no_translatable_subtitle' }),
    ).toBeNull();
    expect(translationTerminal({ status: 'deferred', reason: 'no_space' })).toBeNull();
    expect(translationTerminal({ status: 'ok', reason: null })).toBeNull();
    expect(translationTerminal(null)).toBeNull();
  });
});

describe('translationRevision', () => {
  it('is stable for the same delivery and changes with status or timestamp', () => {
    expect(translationRevision(null)).toBe('none');
    expect(
      translationRevision({
        status: 'failure',
        reason: 'qa_systemic',
        at: '2026-12-25T10:00:00.000Z',
      }),
    ).toBe('failure@2026-12-25T10:00:00.000Z');
    expect(translationRevision({ status: ' FAILURE ', at: '2026-12-25T10:00:00.000Z' })).toBe(
      'failure@2026-12-25T10:00:00.000Z',
    );
    expect(translationRevision({ status: 'failure' })).toBe('failure@');
    expect(translationRevision({ status: 'deferred', at: '2026-12-25T10:00:00.000Z' })).not.toBe(
      translationRevision({ status: 'failure', at: '2026-12-25T10:00:00.000Z' }),
    );
    expect(translationRevision({ status: 'failure', at: '2026-12-25T10:01:00.000Z' })).not.toBe(
      translationRevision({ status: 'failure', at: '2026-12-25T10:00:00.000Z' }),
    );
  });
});
