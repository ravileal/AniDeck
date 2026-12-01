/**
 * Read the subtitle languages a release page declares (T15.1).
 *
 * Only **subtitle context** counts: a line that mentions subtitles at all — or a line that sits under
 * a line mentioning them (T18.4) — and file names with a subtitle extension. That split is the whole
 * point of the rule — the measured KAF page says `🎧 MULTi VF/VOSTFR` and `💬 Sous-titres :
 * Français`, and a release that only lists its *audio* languages must not be priced as a subtitle
 * claim. The claim is read per **clause** (T17.3).
 *
 * The page is read as a **section** too (T18.4): a header such as `Subtitles Info:` or `Legendas:`
 * governs the language-only lines under it, so one language per line still lists every track; the
 * section ends at the next field header (`Audio Info:`, `Video Info:`, `Chapters:`, `Duration:`) and
 * at the end of the description. A bracketed group *inside* such a clause is a language separator,
 * not a word (T18.5): `Subtitles: [ENG][POR-BR]` lists English and Portuguese, while `[1080p]` and
 * `[Multi-Sub]` are not languages.
 *
 * **A Portuguese audio track is a language signal too.** A dubbed PT-BR track is a better release for
 * a PT-BR viewer, not a worse one, so an audio language counts **only when it is Portuguese**: it
 * answers `ptbr` with a `page_audio:ptbr` reason and never adds a foreign code, while
 * `Audios: Japanese, English` alone still answers `null` (measured: Nyaa 1699773, `[Multi-Dub]`).
 *
 * Deterministic and pure; `null` when the page names no language at all (an unread page and a silent
 * page stay distinguishable: the first has no description, the second has an empty `reasons`).
 */

import type { ReleaseDescription } from '../description.js';
import {
  AUDIO_TRACK_RE,
  MEDIAINFO_END_RE,
  MEDIAINFO_LANGUAGE_RE,
  MEDIAINFO_TRACK_HEADER_RE,
  SECTION_HEADER_RE,
  SUBTITLE_CLAUSE_SPLIT_RE,
  SUBTITLE_CONTEXT_RE,
  SUBTITLE_FILE_RE,
  SUBTITLE_LANGUAGE_MARKS,
  isBareLanguageClause,
  languageOccurrences,
  namesAudioTrack,
  trackLanguageCodes,
  type LanguageOccurrence,
} from './subtitle-languages.js';

/** What the page said about subtitles: a class to apply, plus the evidence lines naming it. */
export interface DescriptionSubtitleVerdict {
  /** `ptbr`, `multi` (two or more languages, no PT), `unknown` (one foreign track) or `null`. */
  readonly subs: string | null;
  /** `page_subs:…` lines; empty when the page names no subtitle language. */
  readonly reasons: string[];
}

/** Everything the reader collects while it walks the page. */
interface SubtitleEvidence {
  readonly codes: string[];
  /** `true` once an audio track (or an audio section) names Portuguese. */
  audioPtbr: boolean;
  /** `true` once a MediaInfo `Text` block names English, so the reason names the class. */
  mediainfoEnglish: boolean;
}

/** The MediaInfo block the current line belongs to (`Text` is the only one read). */
type MediaInfoBlock = 'video' | 'audio' | 'text' | 'menu';

interface DescriptionReaderState {
  subtitleSection: boolean;
  audioSection: boolean;
  block: MediaInfoBlock | null;
}

/** One clause and the language marks it states. */
interface Clause {
  readonly clause: string;
  readonly occurrences: LanguageOccurrence[];
  readonly audio: boolean;
}

function addCode(evidence: SubtitleEvidence, code: string): void {
  if (!evidence.codes.includes(code)) evidence.codes.push(code);
}

/** Add every language mark of one clause, keeping PT audio out of the subtitle claim. */
function readClaim(
  evidence: SubtitleEvidence,
  clause: string,
  occurrences: readonly LanguageOccurrence[],
): void {
  for (const occurrence of occurrences) {
    // An audio track never adds a subtitle language, but a Portuguese one still names the language
    // the release carries: a dubbed PT-BR track is a PT-BR release.
    if (namesAudioTrack(clause, occurrence)) {
      if (occurrence.code === 'pt') evidence.audioPtbr = true;
      continue;
    }
    addCode(evidence, occurrence.code);
  }
}

/**
 * The clauses one claiming clause also reads. `Portuguese and Spanish subtitles` has the keyword
 * trailing: a bare language right before a claiming clause shares that claim, unless it names audio.
 */
function claimSources(
  section: boolean,
  keyword: boolean,
  current: Clause,
  previous: Clause | undefined,
): Clause[] {
  if (
    !section &&
    keyword &&
    previous !== undefined &&
    !previous.audio &&
    isBareLanguageClause(previous.clause, previous.occurrences)
  ) {
    return [previous, current];
  }
  return [current];
}

/**
 * Read one line as a claim. The clause split of T17.3 decides which half of the line owns a
 * language; `section` says the line sits under a subtitle header, so every clause of it claims
 * (T18.4) — the per-track annotations of `**English** (NF_English), ASS` included.
 */
function readClaimLine(evidence: SubtitleEvidence, line: string, section: boolean): void {
  let inherited = false;
  let previous: Clause | undefined;
  for (const clause of line.split(SUBTITLE_CLAUSE_SPLIT_RE)) {
    const current: Clause = {
      clause,
      occurrences: languageOccurrences(clause),
      audio: AUDIO_TRACK_RE.test(clause),
    };
    const keyword = SUBTITLE_CONTEXT_RE.test(clause);
    // A list reads `Subtitles: English, Portuguese` with the keyword leading: a clause without one
    // continues the claim of the clause before it, until an audio clause ends the run.
    const claims: boolean = section || keyword || inherited;
    if (claims) {
      for (const source of claimSources(section, keyword, current, previous)) {
        readClaim(evidence, source.clause, source.occurrences);
      }
    }
    inherited = claims && !current.audio;
    previous = current;
  }
}

/**
 * `true` when a line names Portuguese in an audio position. Only a line that is a **list of
 * tracks** counts, so a Portuguese synopsis under an `Audios:` header stays prose, not a track.
 */
function readAudioLine(evidence: SubtitleEvidence, line: string): void {
  const occurrences = languageOccurrences(line);
  if (!isBareLanguageClause(line, occurrences)) return;
  if (occurrences.some((occurrence) => occurrence.code === 'pt')) evidence.audioPtbr = true;
}

/**
 * `true` when a mark is tied to an audio word outside any subtitle claim (`Português dublado`).
 * The qualification is the strict one `namesAudioTrack` already applies, so a Portuguese sentence
 * that merely sits near the word "áudio" is not a track.
 */
function readAudioProse(evidence: SubtitleEvidence, line: string): void {
  for (const clause of line.split(SUBTITLE_CLAUSE_SPLIT_RE)) {
    for (const occurrence of languageOccurrences(clause)) {
      if (occurrence.code === 'pt' && namesAudioTrack(clause, occurrence))
        evidence.audioPtbr = true;
    }
  }
}

function resetSections(state: DescriptionReaderState): void {
  state.subtitleSection = false;
  state.audioSection = false;
}

/**
 * Consume a MediaInfo line when the current block applies. A MediaInfo dump is read as blocks, not
 * as a subtitle section: only a `Text` block's own `Language :` field is subtitle evidence. Track
 * fields (`Title :`, `Format :`, `Default :`, …) stay inside the block; the next track header or the
 * dump's closing line ends it.
 */
function readMediaInfoLine(
  state: DescriptionReaderState,
  evidence: SubtitleEvidence,
  line: string,
): boolean {
  const trackHeader = MEDIAINFO_TRACK_HEADER_RE.exec(line);
  if (trackHeader !== null) {
    state.block = trackHeader[1]!.toLowerCase() as MediaInfoBlock;
    resetSections(state);
    return true;
  }
  if (MEDIAINFO_END_RE.test(line)) {
    state.block = null;
    resetSections(state);
    return true;
  }
  if (state.block === null) return false;
  if (state.block === 'text') {
    const language = MEDIAINFO_LANGUAGE_RE.exec(line);
    if (language !== null) readTrackLanguage(evidence, language[1]!);
  }
  return true;
}

/** Add the languages a MediaInfo `Language :` field states; English is remembered for the label. */
function readTrackLanguage(evidence: SubtitleEvidence, value: string): void {
  for (const code of trackLanguageCodes(value)) {
    if (code === 'en') evidence.mediainfoEnglish = true;
    addCode(evidence, code);
  }
}

/**
 * Consume a field header (`Audios:`, `Video Info:`, `Chapters:`). A header that names **audio**
 * opens an audio section of its own: its language list names tracks, never subtitle claims, and only
 * Portuguese is read out of it. A header that mentions subtitles is handled as prose, not here.
 */
function readHeaderLine(
  state: DescriptionReaderState,
  evidence: SubtitleEvidence,
  line: string,
): boolean {
  if (SUBTITLE_CONTEXT_RE.test(line)) return false;
  if (!SECTION_HEADER_RE.test(line)) return false;
  state.subtitleSection = false;
  const colon = line.indexOf(':');
  state.audioSection = AUDIO_TRACK_RE.test(line.slice(0, colon));
  if (state.audioSection) readAudioLine(evidence, line.slice(colon + 1));
  return true;
}

/** Read one ordinary line: a subtitle claim, a line under a subtitle section, or audio prose. */
function readProseLine(
  state: DescriptionReaderState,
  evidence: SubtitleEvidence,
  line: string,
): void {
  if (SUBTITLE_CONTEXT_RE.test(line)) {
    readClaimLine(evidence, line, state.subtitleSection);
    // The header itself governs the lines under it (T18.4), so `Subtitles Info:` alone followed by
    // one language per line names every track it lists.
    state.subtitleSection = true;
    state.audioSection = false;
    return;
  }
  if (state.subtitleSection) {
    readClaimLine(evidence, line, true);
    return;
  }
  if (state.audioSection) {
    readAudioLine(evidence, line);
    return;
  }
  readAudioProse(evidence, line);
}

function readDescriptionText(evidence: SubtitleEvidence, text: string): void {
  const state: DescriptionReaderState = {
    subtitleSection: false,
    audioSection: false,
    block: null,
  };
  for (const line of text.split('\n')) {
    if (readMediaInfoLine(state, evidence, line)) continue;
    if (readHeaderLine(state, evidence, line)) continue;
    readProseLine(state, evidence, line);
  }
}

/** A `*.ass`/`*.srt` file name states its language in the stem (`… - 01.ptbr.ass`). */
function readFileNames(evidence: SubtitleEvidence, files: readonly string[]): void {
  for (const file of files) {
    if (!SUBTITLE_FILE_RE.test(file)) continue;
    const stem = file.replace(SUBTITLE_FILE_RE, '');
    for (const mark of SUBTITLE_LANGUAGE_MARKS) {
      if (mark.file.test(stem)) addCode(evidence, mark.code);
    }
  }
}

/** The `page_subs:` evidence lines for the codes the page named. */
function subtitleReasonList(codes: readonly string[], mediainfoEnglish: boolean): string[] {
  if (codes.length === 0) return [];
  if (codes.includes('pt')) return ['page_subs:ptbr'];
  if (codes.length > 1) return [`page_subs:multi:${codes.join('+')}`];
  return [`page_subs:${codes[0] === 'en' && mediainfoEnglish ? 'eng' : codes[0]!}`];
}

/** The class the collected evidence settles, plus its reasons. */
function buildVerdict(evidence: SubtitleEvidence): DescriptionSubtitleVerdict {
  const codes = evidence.codes;
  const subtitleReasons = subtitleReasonList(codes, evidence.mediainfoEnglish);
  // Portuguese audio answers the question the subtitle claim answers, so it settles the class as
  // `ptbr` on its own; the subtitle evidence, when the page also lists one, still rides in the
  // reasons. A page with no Portuguese at all keeps the subtitle rule exactly as it was.
  if (evidence.audioPtbr) {
    return { subs: 'ptbr', reasons: [...subtitleReasons, 'page_audio:ptbr'] };
  }
  if (codes.length === 0) return { subs: null, reasons: [] };
  if (codes.includes('pt')) return { subs: 'ptbr', reasons: subtitleReasons };
  if (codes.length > 1) return { subs: 'multi', reasons: subtitleReasons };
  // One foreign track is not a PT-BR track and not "multi". English is a class of its own: a page
  // that names exactly one English subtitle track settles `eng`; any other single language stays
  // `unknown`, with the reason naming the language that settled it.
  return { subs: codes[0] === 'en' ? 'eng' : 'unknown', reasons: subtitleReasons };
}

export function descriptionSubtitleVerdict(
  description: ReleaseDescription | null,
): DescriptionSubtitleVerdict {
  if (description === null) return { subs: null, reasons: [] };
  const evidence: SubtitleEvidence = { codes: [], audioPtbr: false, mediainfoEnglish: false };
  readDescriptionText(evidence, description.text);
  readFileNames(evidence, description.files);
  return buildVerdict(evidence);
}
