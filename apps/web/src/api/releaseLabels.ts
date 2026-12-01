import type { ParsedReleaseDTO, ReleaseVerdict, SubtitleVerdict } from './types';

/**
 * Parser tokens → the words the release table shows.
 *
 * The api stores the parser's own strings and serves them unchanged, so a token the web has never
 * heard of reaches these helpers first: the day an indexer teaches the parser `x265`, or the scorer
 * learns a new subtitle verdict, this file already has the value. The helpers used to be exhaustive
 * `switch`es with no default, which answered `undefined` and left an empty chip — a hole the user
 * cannot even name in a report. Every lookup now ends in `humaniseToken`, and `satisfies` keeps the
 * known list complete against the DTO, so a token added in the api is a compile error here instead
 * of a blank chip in production.
 */

/** Last resort: the token itself in caps. Underscores become spaces — never snake_case in the UI. */
const humaniseToken = (token: string): string => {
  const label = token.replace(/_/g, ' ').trim().toUpperCase();
  return label === '' ? '—' : label;
};

const pickLabel = (labels: Readonly<Record<string, string>>, token: string): string =>
  labels[token] ?? humaniseToken(token);

const SUBS_LABELS = {
  ptbr: 'PT-BR',
  multi: 'Multi',
  eng: 'Inglês',
  raw: 'Raw',
  unknown: 'Desconhecido',
} satisfies Record<SubtitleVerdict, string>;

/** Subtitle verdict as the one word a user scanning the table needs. */
export const subsLabel = (subs: string): string => pickLabel(SUBS_LABELS, subs);

const CODEC_LABELS = {
  h264: 'H.264',
  h265: 'H.265',
  av1: 'AV1',
} satisfies Record<NonNullable<ParsedReleaseDTO['codec']>, string>;

/** Video codec as the chip states it; `null` is "the parser found none", an unknown token is said. */
export const codecLabel = (codec: string | null): string =>
  codec === null ? '—' : pickLabel(CODEC_LABELS, codec);

const SOURCE_LABELS = {
  BD: 'Blu-ray',
  WEB: 'WEB',
  TV: 'TV',
  DVD: 'DVD',
} satisfies Record<NonNullable<ParsedReleaseDTO['source']>, string>;

/** Where the release came from; `null` is "the parser found none", an unknown token is said. */
export const sourceLabel = (source: string | null): string =>
  source === null ? '—' : pickLabel(SOURCE_LABELS, source);

const VERDICT_LABELS = {
  accepted: 'Aprovado',
  rejected: 'Rejeitado',
  unsure: 'Em dúvida',
} satisfies Record<ReleaseVerdict, string>;

/** Scorer verdict, in PT-BR because it is user-facing. */
export const verdictLabel = (verdict: string): string => pickLabel(VERDICT_LABELS, verdict);
