import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SeasonCardSubtitle, SeasonCardTitle } from './textBlock';

/**
 * The season card's two text boxes, as the browser will receive them.
 *
 * jsdom has no layout and no clamp, so the numbers pinned here are the ones the card *declares* —
 * the box that makes the reticências happen and keeps the next line on its y. The geometry (a card
 * whose English title wraps is no longer taller than its neighbours) is measured in
 * `tests/visual/season-card-text.spec.ts`, where a real Chromium answers.
 *
 * The romaji is the recorded one from the sandbox's cour: 233 characters, eight lines in a 221 px
 * column before the clamp.
 */
const LONG_TITLE =
  'Tsuihou Sareta Cheat Fuyo Majutsushi wa Kimama na Second Life wo Ouka Suru.: Ore wa Buki dake ja Naku, Arayuru Mono ni "Kyouka Point" wo Fuyo Dekiru shi, Ore no Ishi de Itsudemo Kouka wo Kaijo Dekiru kedo, Nokotta Hitotachi Daijoubu?';

afterEach(cleanup);

describe('SeasonCardTitle', () => {
  it('declares the two-line box instead of letting the string grow the card', () => {
    const { container } = render(<SeasonCardTitle title={LONG_TITLE} />);

    const title = container.querySelector<HTMLElement>('.season-card-title');
    expect(title).not.toBeNull();
    // The whole string stays in the DOM: the cut is the CSS clamp, so the accessible name is the
    // full title, never a string sliced by hand.
    expect(title?.textContent).toBe(LONG_TITLE);
    expect(title?.style.display).toBe('-webkit-box');
    expect(title?.style.overflow).toBe('hidden');
    // Both spellings: the kit ships only the prefixed one, and an engine reading the standard name
    // must not be left unclamped.
    expect(title?.style.getPropertyValue('-webkit-line-clamp')).toBe('2');
    expect(title?.style.getPropertyValue('line-clamp')).toBe('2');
  });

  it('reserves two lines so a one-line romaji occupies the same box as a long one', () => {
    const { container } = render(<SeasonCardTitle title="Fool Night" />);

    const title = container.querySelector<HTMLElement>('.season-card-title');
    // 2 × the pinned 1.3 line-height: the reservation is what keeps the subtitle and the meta line
    // of every card in a row at one y.
    expect(title?.style.minHeight).toBe('2.6em');
    expect(title?.style.lineHeight).toBe('1.3');
  });
});

describe('SeasonCardSubtitle', () => {
  it('clamps the English title to one line: a gloss is not worth a second row', () => {
    const { container } = render(
      <SeasonCardSubtitle title="The Laid-Off Cheat-Granting Mage Enjoys a Second Lease on Life" />,
    );

    const subtitle = container.querySelector<HTMLElement>('.season-card-subtitle');
    expect(subtitle?.textContent).toBe(
      'The Laid-Off Cheat-Granting Mage Enjoys a Second Lease on Life',
    );
    expect(subtitle?.style.display).toBe('-webkit-box');
    expect(subtitle?.style.overflow).toBe('hidden');
    expect(subtitle?.style.getPropertyValue('-webkit-line-clamp')).toBe('1');
    expect(subtitle?.style.getPropertyValue('line-clamp')).toBe('1');
    // One reserved line: the meta line under it starts at the same y whether the entry has an
    // English title or not, which is why an empty string still renders the box.
    expect(subtitle?.style.minHeight).toBe('1.3em');
    expect(subtitle?.style.lineHeight).toBe('1.3');
  });

  it('keeps the box when the entry has no English title', () => {
    const { container } = render(<SeasonCardSubtitle title="" />);

    const subtitle = container.querySelector<HTMLElement>('.season-card-subtitle');
    expect(subtitle).not.toBeNull();
    expect(subtitle?.style.minHeight).toBe('1.3em');
  });
});
