/**
 * The closed vocabulary a **description** criterion matches (T14.1), as data.
 *
 * Every token is a built-in regex — the screen only offers its label — so no user pattern ever runs
 * against release notes. The list is ordered as the screen shows it and the ids are stable.
 */

/**
 * The closed vocabulary a description criterion matches (T14.1).
 *
 * Descriptions are written by humans in PT-BR, English and Chinese, so the tokens are the handful
 * of facts a release page actually states — which languages are in the subtitle tracks, whether the
 * track is burned in, and whether there is any track at all. Every token is a built-in regex; the
 * screen only offers its label, so no user regex ever runs against release notes.
 */
export const DESCRIPTION_TOKEN_DEFINITIONS = [
  {
    id: 'ptbr',
    label: 'PT-BR',
    source:
      'pt[\\s_-]?br|portugu[eê]s|portuguese|brazilian|dublado|legendas?\\s*(?:em|:)?\\s*pt\\b',
  },
  {
    id: 'eng',
    label: 'Inglês',
    source: 'english|ingl[eê]s|\\beng\\b|legendas?\\s*(?:em|:)?\\s*english',
  },
  {
    id: 'multi',
    label: 'Multi',
    source: 'multi[\\s-]?subs?|multi[\\s-]?subtitle[sd]?|multisubs?|multi[\\s-]?legendas?',
  },
  {
    id: 'raw',
    label: 'Raw (sem legenda)',
    source: '\\braw\\b|sem legendas?|no subs?(?:titles?)?|unsubbed',
  },
  {
    id: 'hardsub',
    label: 'Hardsub (embutida)',
    source:
      'hardsub|hard[\\s-]?sub(?:bed)?|legendas?\\s+(?:fixa|embutida|queimada)|内嵌|內嵌|硬字幕',
  },
  {
    id: 'softsub',
    label: 'Softsub (solta)',
    source:
      'softsub|soft[\\s-]?sub(?:bed)?|legendas?\\s+(?:solta|externa|avulsa|separada)|外挂|外掛|软字幕',
  },
] as const;

/** One built-in description token, as the screen lists it. */
export type DescriptionTokenDefinition = (typeof DESCRIPTION_TOKEN_DEFINITIONS)[number];
/** Id of a built-in description token (`ptbr`, `hardsub`, …). */
export type DescriptionToken = DescriptionTokenDefinition['id'];

/** Every token id, in catalog order. */
export const DESCRIPTION_TOKENS: readonly DescriptionToken[] = DESCRIPTION_TOKEN_DEFINITIONS.map(
  (definition) => definition.id,
);

const descriptionTokenCache = new Map<string, RegExp>();

function compiledDescriptionToken(token: string): RegExp | null {
  const cached = descriptionTokenCache.get(token);
  if (cached !== undefined) return cached;
  const definition = DESCRIPTION_TOKEN_DEFINITIONS.find((candidate) => candidate.id === token);
  if (definition === undefined) return null;
  const compiled = new RegExp(definition.source, 'i');
  descriptionTokenCache.set(token, compiled);
  return compiled;
}

/** `true` when the id is one of the built-in description tokens. */
export function isDescriptionToken(value: unknown): value is DescriptionToken {
  return typeof value === 'string' && DESCRIPTION_TOKENS.includes(value as DescriptionToken);
}

/** `true` when the normalised description text states this token. */
export function descriptionTokenMatches(token: DescriptionToken, text: string): boolean {
  const compiled = compiledDescriptionToken(token);
  return compiled !== null && compiled.test(text);
}
