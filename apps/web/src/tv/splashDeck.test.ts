import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The deck behind the mark, pinned by the measurement that fixed it.
 *
 * The bug the operator saw on the TV was a black band tracing the D near the end of the entrance.
 * It was not the mark's `clip-path`: the front card (a rigid −9° rectangle in the old fan) swept
 * 20 px across the D's 19 px left stem (artwork x 694–915 of 1600, i.e. 43.4 %–57.2 % of the
 * lockup's width), covering 13 px of it. With the stem half hidden, the mark's own notch — black
 * by design — read as a border around the letter.
 *
 * The reference runs a *loose* fan instead: measured frame by frame off `design/source/splash.gif`
 * (frames 26–30, 640×360), the back card sits at −19°, the middle one at −4° and the front one is
 * square to the frame, each rotating about its bottom-right corner so the deck converges at the
 * mark's lower left. That is what these assertions pin: the front card stops short of the stem, the
 * angles are the measured ones, and the two front cards keep a dark seam on their leading edge.
 *
 * jsdom paints nothing, so the contract is read from the stylesheet — the same way the splash's
 * other rules are pinned in `TvShellPage.test.tsx`.
 */

const read = (candidates: string[]): string => {
  const found = [
    ...candidates,
    ...candidates.map((candidate) => `apps/web/${candidate}`),
    ...candidates.map((candidate) => `../${candidate}`),
    ...candidates.map((candidate) => `../../${candidate}`),
  ]
    .map((path) => resolve(process.cwd(), path))
    .find((path) => existsSync(path));
  return found === undefined ? '' : readFileSync(found, 'utf8');
};

const css = (): string => read(['src/tv/tv.css']);
const shell = (): string => read(['webos/index.html']);

/** The declarations of one rule block, comments stripped. */
const declarations = (source: string, selector: string): Record<string, string> => {
  const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rule = new RegExp(
    `(?:^|\\n)[ \\t]*${escape(selector)}(?![\\w-])[^{}]*\\{([^}]*)\\}`,
    'm',
  ).exec(source);
  if (rule === null) return {};
  const body = (rule[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
  return Object.fromEntries(
    body
      .split(';')
      .map((line) => line.trim())
      .filter((line) => line !== '' && line.includes(':'))
      .map((line) => [
        line.slice(0, line.indexOf(':')).trim(),
        line.slice(line.indexOf(':') + 1).trim(),
      ]),
  );
};

const percent = (value: string | undefined): number => {
  const found = /(-?\d+(?:\.\d+)?)%/.exec(value ?? '');
  return found === null ? Number.NaN : Number(found[1]);
};

/**
 * The D's left stem, in % of the lockup's width.
 *
 * The mark's own path (`splash-lockup.svg`, the `dClip` path) puts its leftmost point at artwork
 * x 694 of the viewBox's 1600 — 43.375 %. The lockup is the artwork's own 16:9 frame, so the
 * percentage carries over without a scale factor.
 */
const STEM_LEFT = (694 / 1600) * 100;

describe('the splash deck sits behind the D without covering its stem (measured off the GIF)', () => {
  /** The base rule plus the card's own, i.e. what the cascade resolves for that card. */
  const merged = (selector: string): Record<string, string> => ({
    ...declarations(css(), '.tv-splash-card'),
    ...declarations(css(), selector),
  });

  const deck = (): Record<'3' | '2' | '1', Record<string, string>> => ({
    '3': merged(".tv-splash-card[data-card='3']"),
    '2': merged(".tv-splash-card[data-card='2']"),
    '1': merged(".tv-splash-card[data-card='1']"),
  });

  it('leaves the D’s 19 px stem whole: the front card stops before x 43.375 %', () => {
    const front = deck()['1'];
    const right = percent(front['left']) + percent(front['width']);
    expect(Number.isNaN(right)).toBe(false);
    // This is the regression: the old 43.85 % + 2.05 % front card ended at 45.9 %, 2.5 points
    // inside the stem, and its −9° rotation swept the edge from 43.9 % (top) to 45.9 % (bottom).
    expect(right).toBeLessThanOrEqual(STEM_LEFT);
    // …with a little air, so a future nudge of the stem or the card cannot land on its edge.
    expect(STEM_LEFT - right).toBeGreaterThan(0.1);
  });

  it('keeps the reference’s angles: the back cards lean, the front card is square', () => {
    const cards = deck();
    expect(cards['3']['--fan']).toBe('-19deg');
    expect(cards['2']['--fan']).toBe('-4deg');
    expect(cards['1']['--fan']).toBe('0deg');
    // A rigid fan (three equal steps) is what tilted the front card across the stem; the measured
    // steps are 15° and 4°, and the assertion keeps them from collapsing back into a rigid one.
    const angle = (value: string | undefined): number => Number(/(-?\d+)/.exec(value ?? '')?.[1]);
    const lean = (back: string | undefined, front: string | undefined): number =>
      Math.abs(angle(back) - angle(front));
    expect(lean(cards['3']['--fan'], cards['2']['--fan'])).toBeGreaterThanOrEqual(10);
    expect(lean(cards['2']['--fan'], cards['1']['--fan'])).toBeLessThanOrEqual(6);
  });

  it('stacks the three slivers back to front, each one inside the frame', () => {
    const cards = deck();
    const left = (card: Record<string, string>): number => percent(card['left']);
    expect(left(cards['3'])).toBeLessThan(left(cards['2']));
    expect(left(cards['2'])).toBeLessThan(left(cards['1']));
    for (const card of Object.values(cards)) {
      // The cards rotate about their bottom-right corner, so their tops land inside the mark's
      // own vertical band (32 %–68 % of the lockup) and never drift over the wordmark.
      const bottom = percent(card['top']) + percent(card['height']);
      expect(percent(card['top'])).toBeGreaterThan(32);
      expect(bottom).toBeLessThan(68);
    }
  });

  it('separates the sheets with a dark seam instead of a gap of pure black', () => {
    const cards = deck();
    expect(cards['3']['box-shadow']).toBeUndefined();
    // The seam sits on the leading edge of the two front cards, which overlap the sheet behind
    // them — exactly the shadow the reference casts between its slivers.
    expect(cards['2']['box-shadow']).toMatch(/-?\d+px 0 0 #000\b/);
    expect(cards['1']['box-shadow']).toMatch(/-?\d+px 0 0 #000\b/);
  });

  it('keeps the webOS shell’s copy of the deck on the same numbers', () => {
    const values = (source: string, prefix: string): string[] => {
      const base = declarations(source, `${prefix}.brand-card`);
      return ['3', '2', '1'].map((card) => {
        const own = declarations(source, `${prefix}.brand-card[data-card='${card}']`);
        return ['--fan', 'top', 'left', 'width', 'height', 'border-right', 'box-shadow']
          .map((key) => own[key] ?? base[key] ?? '')
          .join('|');
      });
    };
    expect(shell()).not.toBe('');
    expect(values(shell(), '#splash .')).toEqual(values(css(), '.tv-splash-'));
  });
});
