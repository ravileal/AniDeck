/**
 * The language vocabulary of a release page: one mark per language, each with three shapes —
 * prose (`Français`, `português`, `VOSTFR`), a file-stem marker (`01.ptbr.ass`) and a bracketed
 * token (`[POR-BR]`) — plus the pure helpers that read those marks out of a clause.
 *
 * The shapes are separate on purpose: `de`, `es` and `it` are ordinary words in Portuguese/French
 * prose, so a two-letter marker is only read out of a *file name*, never out of a sentence. Both are
 * compiled once, at module load. Nothing here knows about sections or verdicts; that is
 * `description-subs.ts`.
 */

export interface SubtitleLanguageMark {
  readonly code: string;
  /** A language word standing alone in a sentence (`Français`, `português`, `VOSTFR`). */
  readonly prose: RegExp;
  /** A marker between the separators of a file stem (`01.ptbr.ass`). */
  readonly file: RegExp;
  /** The whole `file` vocabulary, anchored: one bracketed token (`[POR-BR]`, `[ENG]`). */
  readonly token: RegExp;
}

const LANGUAGE_BOUNDARY_BEFORE = '(?<![\\p{L}\\p{N}])';
const LANGUAGE_BOUNDARY_AFTER = '(?![\\p{L}\\p{N}])';

function languageMark(
  code: string,
  prose: readonly string[],
  file: readonly string[],
): SubtitleLanguageMark {
  return {
    code,
    // Unicode-aware boundaries: `pt` must not match inside `script`, and `Русский` must still match
    // after a space (an ASCII `\\b` sees a non-word character on both sides and never matches).
    prose: new RegExp(
      `${LANGUAGE_BOUNDARY_BEFORE}(?:${prose.join('|')})${LANGUAGE_BOUNDARY_AFTER}`,
      'iu',
    ),
    file: new RegExp(`(?:^|[._-])(?:${file.join('|')})(?:[._-]|$)`, 'i'),
    token: new RegExp(`^(?:${file.join('|')})$`, 'i'),
  };
}

export const SUBTITLE_LANGUAGE_MARKS: readonly SubtitleLanguageMark[] = [
  languageMark(
    'pt',
    ['por[- ]?br', 'pt[- ]?br', 'ptbr', 'pt', 'portugu[eê]s', 'portuguese', 'brazilian'],
    ['por[- ]?br', 'pt[- ]?br', 'ptbr', 'pt', 'pob', 'por'],
  ),
  languageMark('en', ['english', 'ingl[eê]s'], ['eng', 'en', 'enus', 'engus']),
  languageMark('fr', ['fran[cç]ais', 'french', 'vostfr', 'vff?'], ['fr', 'fre', 'fra']),
  languageMark(
    'es',
    ['espa[ñn]ol', 'spanish', 'castellano', 'latino'],
    ['es', 'spa', 'esp', 'lat'],
  ),
  languageMark('de', ['deutsch', 'german', 'alem[ãa]o'], ['de', 'ger', 'deu']),
  languageMark('it', ['italiano', 'italian'], ['it', 'ita']),
  languageMark('ja', ['japanese', 'japon[eê]s', '日本語'], ['ja', 'jp', 'jpn']),
  languageMark(
    'zh',
    ['chinese', 'chin[eê]s', '中文', '简', '繁'],
    ['zh', 'chi', 'chs', 'cht', 'zho'],
  ),
  languageMark('ko', ['korean', 'coreano', '한국어'], ['ko', 'kor']),
  languageMark('ru', ['russian', 'russo', 'русский'], ['ru', 'rus']),
  languageMark('th', ['thai', 'tailand[eê]s', 'ภาษาไทย'], ['th', 'tha']),
  languageMark('hi', ['hindi', 'हिंदी'], ['hi', 'hin']),
  languageMark('id', ['indonesian', 'indon[eé]sio', 'bahasa indonesia'], ['id', 'ind']),
  languageMark('vi', ['vietnamese', 'vietnamita', 'tiếng việt'], ['vi', 'vie']),
];

/** A line of prose that is talking about subtitle tracks (`Sous-titres :`, `Legendas:`, `字幕`). */
export const SUBTITLE_CONTEXT_RE =
  /sous[- ]?titres?|sous[- ]?titr|subt[ií]tulos?|subtitul|legendas?|subtitles?|\bsubs?\b|\bvostfr\b|softsub|hardsub|субтитр|untertitel|sottotitoli|字幕/i;

/** A file name that carries a subtitle track (`… - 01.ptbr.ass`, `… .srt`). */
export const SUBTITLE_FILE_RE = /\.(?:ass|ssa|srt|sup|vtt)$/i;

/**
 * A MediaInfo track header, alone on its line: `Text`, `Text #1`, `Video`, `Audio #2`, `Menu`.
 *
 * MediaInfo prints one block per stream, each introduced by its kind (`Video`, `Audio`, `Text`) and
 * an optional `#<n>`. A `Text` block is a subtitle track; the other kinds must not contribute a
 * language, because `Language : Japanese` under `Audio` names the audio track.
 */
export const MEDIAINFO_TRACK_HEADER_RE = /^\s*(Video|Audio|Text|Menu)(?:\s*#\s*\d+)?\s*$/i;

/** A line that closes a MediaInfo dump (`[Mediainfo]`, `Chapters:`). */
export const MEDIAINFO_END_RE = /^\s*(?:\[\s*media\s*info\s*\]|chapters?)\b/i;

/** The `Language : <name>` field inside a MediaInfo track block. */
export const MEDIAINFO_LANGUAGE_RE = /^\s*Language\s*:\s*(.+?)\s*$/i;

/**
 * A line that names another **field** of the release page: `Video Info:`, `Audio Info:`,
 * `Chapters:`, `Duration:`, `Codec Audio :`. Such a line ends a subtitle section (T18.4) — the
 * language lines under `Audio Info:` are audio tracks, never subtitle claims.
 *
 * The label is short and colon-terminated, so a prose sentence is not a header. Brackets, parentheses
 * and slashes are excluded from the label on purpose: a markdown link (`[English](https://…)`) is a
 * language line, not a field, and `🎧 MULTi VF/VOSTFR` is a tag line.
 */
export const SECTION_HEADER_RE =
  /^\s*(?:[-*+•>]\s*)?[*`_~]*\s*[^\s:()[\]{}/*_`~][^:()[\]{}/*_`\n]{0,38}?\s*[*`_~]*\s*:/u;

/**
 * What ends a clause: a subtitle claim is read per **clause**, not per line (T17.3). ` and ` joins a
 * list (`Portuguese and Spanish subtitles`), so each half stays its own clause.
 */
export const SUBTITLE_CLAUSE_SPLIT_RE = /\s*\|\s*|[,;.]|\s+and\s+/i;

/**
 * A bracketed group a release page uses as a language separator (`[ENG][POR-BR]`). The brackets are
 * a separator, not a word: only a group that is *entirely* a language marker counts (T18.5).
 */
export const BRACKET_GROUP_RE = /\[([^[\]]{1,40})\]/g;

/** A region suffix a bracketed language token may carry (`POR-BR`, `SPA-LA`, `ENG-US`). */
export const LANGUAGE_REGION_SUFFIX_RE = /[-_ ](?:br|la|us|es)$/i;

/** A word a page uses for an audio track (`English audio`, `dual-audio`, `dublado`). */
export const AUDIO_TRACK_RE = new RegExp(
  `${LANGUAGE_BOUNDARY_BEFORE}(?:[aá]udios?|dublado|dublagem)${LANGUAGE_BOUNDARY_AFTER}`,
  'iu',
);

/** How close a language must sit to the audio word that qualifies it (`English 5.1 audio`). */
const AUDIO_TRACK_GAP = 5;

/** How far back an audio word governs a language it introduces (`audio … Japanese`). */
const AUDIO_TRACK_WINDOW = 28;

/** One place a language mark stands in a clause, with the span it occupies. */
export interface LanguageOccurrence {
  readonly code: string;
  readonly from: number;
  readonly to: number;
}

/** Every language mark a clause states. */
export function languageOccurrences(clause: string): LanguageOccurrence[] {
  const occurrences: LanguageOccurrence[] = [];
  for (const mark of SUBTITLE_LANGUAGE_MARKS) {
    for (const match of clause.matchAll(new RegExp(mark.prose.source, `${mark.prose.flags}g`))) {
      const from = match.index ?? 0;
      occurrences.push({ code: mark.code, from, to: from + match[0].length });
    }
    // A bracketed token is a language only as a whole (`[POR-BR]` yes, `[Multi-Sub]` no), and
    // only inside a clause that claims (T18.5) — the caller consumes occurrences that way.
    for (const match of clause.matchAll(BRACKET_GROUP_RE)) {
      const token = match[1]!.trim().replace(LANGUAGE_REGION_SUFFIX_RE, '');
      if (!mark.token.test(token)) continue;
      const from = match.index ?? 0;
      occurrences.push({ code: mark.code, from, to: from + match[0].length });
    }
  }
  return occurrences;
}

/**
 * `true` when a mark names an **audio** track: right before the word that qualifies it (`English
 * audio`, `Português dublado`), or after an audio word that governs the phrase (`audio … Japanese`).
 * A mark that runs into a subtitle word stays a subtitle mark, even with audio mentioned nearby
 * (`Japanese audio with English subtitles`).
 */
export function namesAudioTrack(clause: string, occurrence: LanguageOccurrence): boolean {
  const after = clause.slice(occurrence.to);
  const audio = AUDIO_TRACK_RE.exec(after);
  if (audio !== null && audio.index <= AUDIO_TRACK_GAP) return true;
  const subtitle = SUBTITLE_CONTEXT_RE.exec(after);
  if (subtitle !== null && subtitle.index <= AUDIO_TRACK_GAP) return false;
  return AUDIO_TRACK_RE.test(clause.slice(Math.max(0, occurrence.from - AUDIO_TRACK_WINDOW)));
}

/** `true` when a clause is nothing but a language (`Portuguese`, ` Portuguese (BR)`). */
export function isBareLanguageClause(
  clause: string,
  occurrences: readonly LanguageOccurrence[],
): boolean {
  if (occurrences.length === 0) return false;
  let rest = '';
  let cursor = 0;
  for (const occurrence of [...occurrences].sort((left, right) => left.from - right.from)) {
    rest += `${clause.slice(cursor, occurrence.from)} `;
    cursor = occurrence.to;
  }
  rest += clause.slice(cursor);
  return !/[\p{L}\p{N}]/u.test(rest.replace(/\([^)]*\)/g, ' '));
}

/**
 * The language codes a MediaInfo `Language :` value states. The value is read through the same
 * vocabulary as every other claim, so `English` → `en` and `Japanese` → `ja`; a bare ISO marker
 * (`en`, `pt-BR`) is the file-name vocabulary, which is already anchored for exactly that shape.
 */
export function trackLanguageCodes(value: string): string[] {
  const trimmed = value.trim();
  const codes: string[] = [];
  for (const mark of SUBTITLE_LANGUAGE_MARKS) {
    if (
      mark.prose.test(trimmed) ||
      mark.token.test(trimmed.replace(LANGUAGE_REGION_SUFFIX_RE, ''))
    ) {
      codes.push(mark.code);
    }
  }
  return codes;
}
