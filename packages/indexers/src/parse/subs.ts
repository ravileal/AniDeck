/**
 * Title-level subtitle and audio signals: what the raw feed title states about subtitle tracks and
 * which audio tracks it carries, read through the ordered value sets (`values.ts`).
 *
 * Patterns are tested against the raw title (brackets intact); only the normalised
 * `title-match.ts` view drops `[CR]`/`[Raw]`. The subtitle class ignores parenthetical **dub**
 * lists, and `MULTi`/`Dual-Audio` are audio tags: they say nothing about subtitles, so they land on
 * `unknown` and `needsDescription` asks the release page (T15.1).
 */

import {
  DEFAULT_VALUE_SETS,
  attributeSetById,
  firstMatchingRule,
  type ScoringValueSets,
} from '../values.js';

/** The subtitle class a title states, or `unknown` when the set has no fallback (or is absent). */
export function detectSubs(title: string, values: ScoringValueSets = DEFAULT_VALUE_SETS): string {
  const set = attributeSetById(values, 'subs');
  if (set === undefined) return 'unknown';
  return firstMatchingRule(set.values, title)?.id ?? 'unknown';
}

/**
 * A parenthetical list of **dub** tracks: `(English, 汉语, … Tiếng Việt Dubs)`. It names the audio
 * tracks a release carries, so it is not evidence about subtitles — reading `Português` out of it
 * would price a Portuguese *dub* as a Portuguese *subtitle* (the AUTISM remux of T15.1's
 * measurement).
 */
const DUB_LIST_RE = /[（(][^()（）]*\b(?:dubs?|doblajes?|dublagem)\s*[)）]/gi;

/** The title with its dub lists removed, for the subtitle class only. */
export function stripDubLists(title: string): string {
  return title.replace(DUB_LIST_RE, ' ');
}

export type AudioTrack = 'jpn' | 'eng' | 'ptbr' | 'multi';

const AUDIO_ORDER: readonly AudioTrack[] = ['jpn', 'eng', 'ptbr', 'multi'];

/**
 * The audio tracks a title names. `Dual-Audio` carries Japanese plus the title's other language
 * (PT-BR when the subtitle class is the first value, English otherwise); `Multi-Audio` is its own
 * track. Bare `English` counts as an audio track only when it is not a subtitle marker.
 */
export function detectAudio(title: string, saysPtbr: boolean): AudioTrack[] {
  const tracks = new Set<AudioTrack>();
  const dual = /\bdual\s*[- ]?\s*(?:a|á)udio\b/i.test(title);
  const multi = /\bmulti\s*[- ]?\s*(?:a|á)udio\b/i.test(title);

  if (multi) {
    tracks.add('multi');
  } else if (dual) {
    tracks.add('jpn');
    tracks.add(saysPtbr ? 'ptbr' : 'eng');
  }

  if (/\b(?:jpn|japanese|jap)\b/i.test(title)) tracks.add('jpn');
  if (/\bdublado\b|\bdublagem\b|[aáAÁ]udio\s*pt[- ]?br\b|\bpt[- ]?br\s*dub/i.test(title)) {
    tracks.add('ptbr');
  }
  if (/\beng(?:lish)?\s*dub\b|\beng(?:lish)?\s*[- ]?\s*(?:audio)\b/i.test(title)) tracks.add('eng');
  if (
    !dual &&
    /\beng(?:lish)?\b(?!\s*[- ]?\s*sub)/i.test(title) &&
    !/\beng(?:lish)?\s*sub/i.test(title)
  ) {
    tracks.add('eng');
  }

  return AUDIO_ORDER.filter((track) => tracks.has(track));
}
