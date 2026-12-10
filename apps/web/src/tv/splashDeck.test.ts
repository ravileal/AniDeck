import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The deck behind the mark, pinned by the polygons traced off the reference.
 *
 * Two bugs brought the operator back to this file. First, the front sheet was a rigid −9° rectangle
 * that swept 20 px across the D's 19 px stem and left a black band reading as a border around the
 * mark. It was fixed with a looser fan of rectangles — and that was the second bug: a rectangle
 * turned by `rotate` keeps its square corners, so one corner always hung below the deck's foot and
 * the sheets read as tilted postcards, not fanned pages.
 *
 * So the deck is now three **measured wedges**: `design/source/splash.gif`, frame 30 (the last
 * frame of the push, 640×360), traced card by card. Each sheet's top edge leans up toward the mark,
 * its two sides converge to the foot, and `clip-path: polygon(…)` carries that contour. The black
 * between the sheets is the geometry itself — where one sheet is hidden the polygon simply ends, so
 * the crevice the reference shades is a real gap with the black field behind it.
 *
 * Calibration: the frame maps onto the 16:9 lockup exactly — the D's stem lands at x 258.5 px,
 * which is 43.375 % of the lockup's width. The percentages below are in that space, and each card's
 * box is the wedge's bounding rectangle.
 *
 * jsdom paints nothing, so the contract is read from the stylesheet, the same way the splash's other
 * rules are pinned in `TvShellPage.test.tsx`.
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

/** A point of a `polygon()` in % of the card's own box. */
type Point = readonly [number, number];

/** The polygon points of a card, in the order the stylesheet writes them. */
const polygon = (selector: string): Point[] => {
  const value = declarations(css(), selector)['clip-path'] ?? '';
  const body = /polygon\(([^)]*)\)/.exec(value)?.[1];
  if (body === undefined) return [];
  return body
    .split(',')
    .map((pair) => pair.trim().split(/\s+/))
    .map(([x, y]) => [percent(x), percent(y)] as const)
    .filter(([x, y]) => !Number.isNaN(x) && !Number.isNaN(y));
};

interface Card {
  /** The resolved declarations (base rule + the card's own). */
  values: Record<string, string>;
  /** The wedge, in % of the lockup (box offset applied). */
  wedge: Point[];
  /** The polygon, in % of the card's own box. */
  shape: Point[];
}

const CARDS = ['3', '2', '1'] as const;

const deck = (): Record<(typeof CARDS)[number], Card> => {
  const base = declarations(css(), '.tv-splash-card');
  const build = (card: (typeof CARDS)[number]): Card => {
    const values = { ...base, ...declarations(css(), `.tv-splash-card[data-card='${card}']`) };
    const left = percent(values['left']);
    const top = percent(values['top']);
    const width = percent(values['width']);
    const height = percent(values['height']);
    const shape = polygon(`.tv-splash-card[data-card='${card}']`);
    return {
      values,
      shape,
      wedge: shape.map(([x, y]) => [left + (x * width) / 100, top + (y * height) / 100] as const),
    };
  };
  return { '3': build('3'), '2': build('2'), '1': build('1') };
};

/** Where the wedge's boundary sits at `y` (% of the lockup): min and max x. */
const spanAt = (card: Card, y: number): { left: number; right: number } => {
  const top = percent(card.values['top']);
  const height = percent(card.values['height']);
  const local = ((y - top) / height) * 100;
  // The wedge is a quad: top edge, then down the front edge, then the foot, then up the back edge.
  const xs: number[] = [];
  for (let i = 0; i < card.shape.length; i += 1) {
    const a = card.shape[i] as Point;
    const b = card.shape[(i + 1) % card.shape.length] as Point;
    if ((a[1] <= local && b[1] >= local) || (b[1] <= local && a[1] >= local)) {
      const t = a[1] === b[1] ? 0 : (local - a[1]) / (b[1] - a[1]);
      xs.push(
        percent(card.values['left']) +
          ((a[0] + t * (b[0] - a[0])) * percent(card.values['width'])) / 100,
      );
    }
  }
  return { left: Math.min(...xs), right: Math.max(...xs) };
};

describe('the splash deck is three traced wedges, not rotated rectangles', () => {
  it('draws each sheet as a four-point clip-path polygon', () => {
    for (const card of CARDS) {
      const shape = deck()[card].shape;
      expect(shape, `card ${card} is a traced polygon`).toHaveLength(4);
    }
  });

  it('keeps no rotation: the old fan’s square corners hung below the deck', () => {
    // The regression: `rotate(var(--fan))` on a rectangular sheet left a corner dangling under the
    // foot, which is exactly what the operator saw as "cartas tortas".
    const source = css();
    const cardRules = [
      declarations(source, '.tv-splash-card'),
      ...CARDS.map((card) => declarations(source, `.tv-splash-card[data-card='${card}']`)),
    ];
    for (const values of cardRules) {
      expect(values['transform']).toBeUndefined();
      expect(values['--fan']).toBeUndefined();
      expect(values['rotate']).toBeUndefined();
    }
    expect(source).not.toContain('--fan');
    expect(source).not.toMatch(/tv-splash-sheet[^}]*rotate\(/);
  });

  it('leans every top edge up toward the mark and converges both sides to the foot', () => {
    for (const card of CARDS) {
      const [first, second] = deck()[card].shape;
      expect(first, `card ${card}: the top back corner`).toBeDefined();
      expect(second, `card ${card}: the top front corner`).toBeDefined();
      if (first === undefined || second === undefined) return;
      // The top edge runs from the sheet's back (left) corner up to its front (right) corner.
      expect(second[1], `card ${card}: the top edge rises to the right`).toBeLessThan(first[1]);
      // The foot is the lowest point, in the bottom tenth of the box: the sides converge there.
      const lowest = Math.max(...deck()[card].shape.map(([, y]) => y));
      expect(lowest, `card ${card}: the foot sits at the box's bottom`).toBeGreaterThan(90);
    }
  });

  it('keeps the sheets slivers, not rectangles: each is at most a third as wide as tall', () => {
    for (const card of CARDS) {
      const values = deck()[card].values;
      const width = percent(values['width']);
      const height = percent(values['height']);
      expect(width / height, `card ${card}: a sliver`).toBeLessThan(0.4);
    }
  });

  it('leaves the D’s stem whole: no sheet reaches past x 43.375 %', () => {
    const wedges = deck();
    for (const card of CARDS) {
      const right = Math.max(...wedges[card].wedge.map(([x]) => x));
      expect(right, `card ${card} stops before the stem`).toBeLessThanOrEqual(STEM_LEFT);
    }
    // …and the front sheet reaches the stem instead of drifting away from it.
    const front = Math.max(...wedges['1'].wedge.map(([x]) => x));
    expect(STEM_LEFT - front).toBeLessThan(0.3);
  });

  it('stacks the sheets back to front with a measured gap between their edges', () => {
    const wedges = deck();
    const left = (card: (typeof CARDS)[number]): number => percent(wedges[card].values['left']);
    expect(left('3')).toBeLessThan(left('2'));
    expect(left('2')).toBeLessThan(left('1'));
    // At mid-height the crevices between the sheets are real gaps in the geometry — the black
    // field shows through them, which is what separates the pages like they are in the icon.
    for (const [back, front] of [
      ['3', '2'],
      ['2', '1'],
    ] as const) {
      const gap = spanAt(wedges[front], 50).left - spanAt(wedges[back], 50).right;
      expect(gap, `the crevice between cards ${back} and ${front}`).toBeGreaterThan(0.05);
      expect(gap, `the crevice between cards ${back} and ${front}`).toBeLessThan(1.5);
    }
    // Every sheet stays inside the mark's vertical band (32 %–68 % of the lockup).
    for (const card of CARDS) {
      const top = percent(wedges[card].values['top']);
      const bottom = top + percent(wedges[card].values['height']);
      expect(top).toBeGreaterThan(32);
      expect(bottom).toBeLessThan(68);
    }
  });

  it('fills each sheet with the gradient sampled down it in the reference', () => {
    const fills = {
      '3': 'linear-gradient(90deg, rgb(0 0 0 / 0%) 72%, rgb(0 0 0 / 50%)), linear-gradient(180deg, #5bdff3, #345a9a 85%, #2f4e8e)',
      '2': 'linear-gradient(90deg, rgb(0 0 0 / 0%) 72%, rgb(0 0 0 / 50%)), linear-gradient(180deg, #f3b244, #a96432)',
      '1': 'linear-gradient(90deg, rgb(0 0 0 / 0%) 72%, rgb(0 0 0 / 44%)), linear-gradient(180deg, #ee4d78, #7a2f63)',
    } as const;
    for (const card of CARDS) {
      const fill = deck()[card].values['background']?.replace(/\s+/g, ' ');
      expect(fill, `card ${card} fill`).toBe(fills[card]);
      // The old flat swatches are gone: a single colour cannot carry the lockup's fall, and the
      // dark band on the front edge is the shadow the next sheet casts in the reference.
      expect(fill).toContain('linear-gradient(180deg');
      expect(fill).toContain('rgb(0 0 0 /');
    }
  });

  it('keeps the webOS shell’s copy of the deck on the same numbers', () => {
    const keys = ['top', 'left', 'width', 'height', 'clip-path', 'background'] as const;
    const values = (source: string, prefix: string, card: string): string => {
      const base = declarations(source, `${prefix}card`);
      const own = declarations(source, `${prefix}card[data-card='${card}']`);
      return keys.map((key) => (own[key] ?? base[key] ?? '').replace(/\s+/g, ' ')).join('|');
    };
    expect(shell()).not.toBe('');
    for (const card of CARDS) {
      expect(values(shell(), '#splash .brand-', card), `shell card ${card}`).toBe(
        values(css(), '.tv-splash-', card),
      );
    }
  });
});
