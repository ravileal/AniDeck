import type { ReactElement } from 'react';
import { clampedBox } from '../clampedBox';

/**
 * The season card's text column: a two-line romaji and a one-line English title, both reserved.
 *
 * The bug this port closes is the one the library's strip fixed and lost with the strip: an AniList
 * cour is not curated, so the romaji runs to 233 characters (`Tsuihou Sareta Cheat Fuyo Majutsushi
 * wa Kimama na Second Life wo Ouka Suru.…`) and the English title next to it runs to two lines in a
 * 221 px column at 1280. The kit's poster rule clamps the romaji, but nothing bounded the English
 * line: the `Ouka Suru` card and its `JoJo` neighbour measured their meta line 16 px below the
 * other two, and the whole «Lançando hoje» row stood 15 px taller than the rows next to it — the
 * card grew to fit the text instead of the text fitting the card.
 *
 * Two lines for the title is what the kit already reserves for a poster, and it is what the season
 * card's column has room for at its narrowest (221 px at 1280, where a 58-character romaji needs
 * exactly two). One line for the English title: it is a gloss, not the title, and a second line is
 * what pushed the meta line out of its row. Both boxes reserve their lines even when the string is
 * shorter — or absent, which is why the subtitle is rendered empty rather than omitted: the meta
 * line has to land on one y whether the entry has an English title or not.
 */
const TITLE_BOX = clampedBox(2);
const SUBTITLE_BOX = clampedBox(1);

/** The romaji inside the reserved two-line box; the box, never the string, is what the wall aligns. */
export function SeasonCardTitle({ title }: { title: string }): ReactElement {
  return (
    <span className="season-card-title" style={TITLE_BOX}>
      {title}
    </span>
  );
}

/** The English title inside its reserved line, cut with reticências instead of wrapping. */
export function SeasonCardSubtitle({ title }: { title: string }): ReactElement {
  return (
    <span className="season-card-subtitle" style={SUBTITLE_BOX}>
      {title}
    </span>
  );
}
