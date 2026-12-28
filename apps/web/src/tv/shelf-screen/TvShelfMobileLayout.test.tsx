import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The phone home/library contract (spec 79), pinned at the sheet level.
 *
 * jsdom has no layout engine, so the measured geometry lives in the Playwright contract
 * (`tests/visual/mobile-library.spec.ts`); this suite proves the rules exist in the mobile block
 * and never leak into the base 10-foot sheet. Every declaration added for the phone lives inside
 * `@media (max-width: 640px)`: desktop/TV keeps the 64px margin, the vertical library wall and the
 * bar at the top.
 */

const webRoot = (): string => {
  const fromRepo = resolve(process.cwd(), 'apps/web/src');
  return existsSync(fromRepo) ? fromRepo : resolve(process.cwd(), 'src');
};

const sheet = (relative: string): string =>
  readFileSync(resolve(webRoot(), relative), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const shelfCss = (): string => sheet('tv/shelf-screen/shelf.css');
const navCss = (): string => sheet('tv/tvNav.css');

/** The balanced `{ … }` block whose opening brace is at `open`. */
const blockAt = (source: string, open: number): string => {
  let depth = 0;
  for (let at = open; at < source.length; at += 1) {
    if (source[at] === '{') depth += 1;
    if (source[at] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, at + 1);
    }
  }
  return '';
};

const mediaBlock = (source: string, query: string): string => {
  const marker = `@media (${query})`;
  const at = source.indexOf(marker);
  if (at < 0) return '';
  const open = source.indexOf('{', at);
  return open < 0 ? '' : blockAt(source, open);
};

const ruleIn = (source: string, selector: string): string => {
  const wanted = selector.replace(/\s+/g, ' ').trim();
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (match[1] ?? '').split(',').map((part) => part.replace(/\s+/g, ' ').trim());
    if (selectors.includes(wanted)) return match[2] ?? '';
  }
  return '';
};

const phoneShelf = (): string => mediaBlock(shelfCss(), 'max-width: 640px');
const phoneNav = (): string => mediaBlock(navCss(), 'max-width: 640px');

const fontSizes = (source: string): number[] =>
  Array.from(source.matchAll(/font-size:\s*([0-9.]+)px/g), (match) => Number(match[1]));

describe('mobile shelf sheet (max-width: 640px)', () => {
  it('declares the 16px phone margins, 112px covers and the 20:9 hero with a 22px radius', () => {
    const shelf = phoneShelf();

    expect(shelf).toMatch(/--tv-shelf-margin:\s*var\(--tv-layout-mobile-page-padding-x\)/);
    expect(shelf).toMatch(/--tv-shelf-poster-w:\s*112px/);
    expect(shelf).toMatch(/--tv-shelf-episode-w:\s*clamp\(/);
    // Positive: room under the fixed bottom navigation so the last cards can scroll clear.
    expect(ruleIn(shelf, '.tv-shelf')).toMatch(
      /padding:\s*4px 0 calc\(var\(--tv-layout-mobile-content-bottom\) \+ 8px\)/,
    );
    // Negative: the base variable stays 64px outside the phone block.
    expect(shelfCss().slice(0, shelfCss().indexOf('@media (max-width: 640px)'))).toMatch(
      /--tv-shelf-margin:\s*64px/,
    );

    expect(ruleIn(shelf, '.tv-shelf .tv-continue-card')).toMatch(/border-radius:\s*22px/);
    expect(ruleIn(shelf, '.tv-shelf .tv-continue-card')).toMatch(/aspect-ratio:\s*20 \/ 9/);
    expect(ruleIn(shelf, '.tv-shelf .tv-continue-card')).toMatch(/max-height:\s*216px/);
    expect(ruleIn(shelf, '.tv-shelf .tv-continue-card::before')).toContain('var(--tv-brand-grad)');
    expect(ruleIn(shelf, '.tv-shelf .tv-continue-title')).toMatch(/white-space:\s*nowrap/);
    expect(ruleIn(shelf, '.tv-shelf .tv-continue-title')).toMatch(/text-overflow:\s*ellipsis/);
    expect(ruleIn(shelf, '.tv-shelf .tv-continue-dots')).toMatch(/bottom:\s*0/);
    expect(ruleIn(shelf, '.tv-shelf .tv-continue-arrow')).toMatch(/width:\s*36px/);
  });

  it('turns «Lançando recentemente» into a touch carousel with 14px cards and no row arrows', () => {
    const shelf = phoneShelf();

    expect(ruleIn(shelf, '.tv-shelf .tv-home-row')).toMatch(
      /padding:\s*36px var\(--tv-shelf-margin\) 26px/,
    );
    expect(ruleIn(shelf, '.tv-shelf .tv-row-arrow')).toMatch(/display:\s*none/);
    expect(ruleIn(shelf, '.tv-shelf .tv-episode-tile')).toMatch(/height:\s*clamp\(/);
    expect(ruleIn(shelf, '.tv-shelf .tv-episode-tile')).toMatch(/border-radius:\s*14px/);
    expect(ruleIn(shelf, '.tv-shelf .tv-episode-tile .tv-tile-meta')).toMatch(/display:\s*none/);
    expect(ruleIn(shelf, '.tv-shelf .tv-episode-still .tv-tile-badge')).toMatch(
      /background:\s*rgb\(0 0 0 \/ 62%\)/,
    );
  });

  it('turns «Biblioteca» into a horizontal shelf with overlaid title and score · studio line', () => {
    const shelf = phoneShelf();

    expect(ruleIn(shelf, '.tv-shelf #tv-section-library .tv-library-grid')).toMatch(
      /display:\s*flex/,
    );
    expect(ruleIn(shelf, '.tv-shelf #tv-section-library .tv-library-grid')).toMatch(
      /overflow-x:\s*auto/,
    );
    expect(ruleIn(shelf, '.tv-shelf #tv-section-library .tv-tile-slot')).toMatch(
      /width:\s*var\(--tv-shelf-poster-w\)/,
    );
    expect(ruleIn(shelf, '.tv-shelf #tv-section-library .tv-tile-thumb')).toMatch(
      /border-radius:\s*14px/,
    );
    const title = ruleIn(shelf, '.tv-shelf #tv-section-library .tv-tile-title');
    expect(title).toMatch(/position:\s*absolute/);
    expect(title).toMatch(/font-size:\s*12px/);
    expect(title).toMatch(/color:\s*var\(--text\)/);
    const submeta = ruleIn(shelf, '.tv-shelf .tv-tile-submeta');
    expect(submeta).toMatch(/display:\s*block/);
    expect(submeta).toMatch(/font-size:\s*12px/);
    expect(submeta).toMatch(/color:\s*var\(--muted\)/);
    // Negative: the base sheet still hides the phone line and keeps the wall as a grid.
    const base = shelfCss().slice(0, shelfCss().indexOf('@media (max-width: 640px)'));
    expect(ruleIn(base, '.tv-shelf .tv-tile-submeta')).toMatch(/display:\s*none/);
    expect(ruleIn(base, '.tv-shelf .tv-library-grid')).toMatch(/display:\s*grid/);
  });

  it('never goes under the 12px font floor in the phone block', () => {
    const sizes = fontSizes(phoneShelf());
    expect(sizes.length).toBeGreaterThan(0);
    for (const size of sizes) expect(size).toBeGreaterThanOrEqual(12);
  });
});

describe('mobile navigation sheet (max-width: 640px)', () => {
  it('turns the destination group into a floating glass pill fixed at the bottom', () => {
    const nav = phoneNav();

    const items = ruleIn(nav, '.tv-topnav--home .tv-topnav-items');
    expect(items).toMatch(/position:\s*fixed/);
    expect(items).toMatch(/left:\s*var\(--tv-layout-mobile-page-padding-x\)/);
    expect(items).toMatch(/right:\s*var\(--tv-layout-mobile-page-padding-x\)/);
    expect(items).toMatch(/bottom:\s*var\(--tv-layout-mobile-pill-bottom\)/);
    expect(items).toMatch(/border-radius:\s*34px/);
    expect(items).toContain('backdrop-filter:');
    expect(items).toMatch(/justify-self:\s*stretch/);
    // Negative: the base group stays centred inside the transparent top bar.
    expect(ruleIn(navCss(), '.tv-topnav-items')).toMatch(/justify-self:\s*center/);
    expect(ruleIn(navCss(), '.tv-topnav-items')).not.toMatch(/position:\s*fixed/);
  });

  it('stacks icon over a visible 12px label and keeps the current tab gradient + underline', () => {
    const nav = phoneNav();

    expect(ruleIn(nav, '.tv-topnav--home .tv-topnav-item')).toMatch(/flex-direction:\s*column/);
    expect(ruleIn(nav, '.tv-topnav--home .tv-topnav-item')).toMatch(/height:\s*56px/);
    const label = ruleIn(nav, '.tv-topnav--home .tv-topnav-label');
    expect(label).toMatch(/display:\s*inline/);
    expect(label).toMatch(/font-size:\s*12px/);
    expect(label).not.toMatch(/display:\s*none/);
    // Non-home screens keep the compact icon-only top bar (labels hidden, 44px items).
    expect(ruleIn(nav, '.tv-topnav-label')).toMatch(/display:\s*none/);
    expect(ruleIn(nav, '.tv-topnav-item')).toMatch(/height:\s*44px/);
    const currentLabel = ruleIn(
      nav,
      ".tv-topnav--home .tv-topnav-item[data-current='true'] .tv-topnav-label",
    );
    expect(currentLabel).toContain('var(--tv-brand-grad)');
    expect(currentLabel).toMatch(/background-clip:\s*text/);
    expect(ruleIn(nav, ".tv-topnav--home .tv-topnav-item[data-current='true']::after")).toMatch(
      /width:\s*22px/,
    );
    // The focus block of light stays after the current-tab rule, so it still wins on the bar.
    expect(nav.indexOf('.tv-topnav--home .tv-topnav-item:focus,')).toBeGreaterThan(
      nav.indexOf(".tv-topnav--home .tv-topnav-item[data-current='true'] {"),
    );
    for (const size of fontSizes(nav)) expect(size).toBeGreaterThanOrEqual(12);
  });

  it('keeps the brand mark on the left, hides the wordmark and shrinks the gear to 40px', () => {
    const nav = phoneNav();

    expect(ruleIn(nav, '.tv-topnav-brand-img')).toMatch(/height:\s*28px/);
    expect(ruleIn(nav, '.tv-topnav-brand-wordmark')).toMatch(/display:\s*none/);
    expect(ruleIn(nav, '.tv-topnav-brand-mark')).toMatch(/display:\s*block/);
    expect(ruleIn(nav, '.tv-topnav-round')).toMatch(/width:\s*40px/);
    expect(ruleIn(nav, '.tv-topnav-round')).toMatch(/height:\s*40px/);
    expect(ruleIn(nav, '.tv-topnav')).toMatch(
      /grid-template-columns:\s*auto minmax\(0, 1fr\) auto/,
    );
  });
});
