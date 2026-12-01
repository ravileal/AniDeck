/**
 * What may follow an alias without naming another show (T15.1): filler words and shapes, another
 * alias of the same series, a film marker, or a release-group suffix riding on a technical tail.
 * Also the token-run search the middle tier is built on.
 */

import { normalizeTitle } from './normalize.js';
import { ARTICLE_TOKEN, EDITION_QUALIFIERS, FRAMES_AS_FILM, isFillerToken } from './vocabulary.js';

/** Every alias token, in order, somewhere in the title tokens (`Shingeki Kyojin` ⊂ `Shingeki no Kyojin`). */
export function containsTokenSequence(
  titleTokens: readonly string[],
  aliasTokens: readonly string[],
): boolean {
  if (aliasTokens.length === 0) return false;
  let position = 0;
  for (const token of titleTokens) {
    if (token === aliasTokens[position]) {
      position += 1;
      if (position === aliasTokens.length) return true;
    }
  }
  return false;
}

/**
 * `true` when the tokens after an alias only qualify it (T15.1).
 *
 * A run that spells **another alias of the same series** is allowed too: `[One Fansub] Sousou no
 * Frieren - S01 … | Frieren: Beyond Journey's End` names the show twice, which is nothing like
 * `… - Marumaru no Mahou (Mini Anime) - 01`, a different AniList entry. The last token is accepted
 * as a release-group suffix when it rides on a technical tail (`… x265-KAF`, `… 264-VARYG`).
 */
export function remainderQualifiesAlias(
  tokens: readonly string[],
  aliases: readonly string[],
): boolean {
  const aliasRuns = aliases
    .map((alias) =>
      normalizeTitle(alias)
        .split(' ')
        .filter((token) => token !== ''),
    )
    .filter((run) => run.length > 0);

  let index = 0;
  while (index < tokens.length) {
    const run = aliasRuns.find(
      (candidate) =>
        candidate.join(' ') === tokens.slice(index, index + candidate.length).join(' '),
    );
    if (run !== undefined) {
      index += run.length;
      continue;
    }

    const token = tokens[index]!;
    if (isFillerToken(token)) {
      index += 1;
      continue;
    }

    // `the Movie`: the article carries no meaning of its own, so it is read only as the front of a
    // film marker.
    if (
      token === ARTICLE_TOKEN &&
      index + 1 < tokens.length &&
      FRAMES_AS_FILM.has(tokens[index + 1]!)
    ) {
      index += 2;
      continue;
    }

    // A group suffix: an unknown word is accepted only as the very last token, right after a
    // technical token (`x265-KAF` → `x265 kaf`). An edition qualifier is not technical, so it never
    // licenses the trailing word (`NANA Original Soundtrack`, T35.1). Anything else is another show.
    const isGroupSuffix =
      index === tokens.length - 1 &&
      index > 0 &&
      isFillerToken(tokens[index - 1]!) &&
      !EDITION_QUALIFIERS.has(tokens[index - 1]!);
    return isGroupSuffix;
  }
  return true;
}
