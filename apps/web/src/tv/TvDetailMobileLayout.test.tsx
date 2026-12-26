import { cleanup, render, screen } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { TvTopNav } from './components/TvTopNav';
import { TvSearchProvider } from './tvSearch';
import { TvStageProvider } from './tvStageProvider';

/**
 * The phone detail contract (spec 81), pinned at the sheet level.
 *
 * jsdom has no layout engine, so the measured geometry lives in the Playwright contract
 * (`tests/visual/detail-mobile.spec.ts`). This suite proves the rules exist inside
 * `@media (max-width: 640px)` and never leak into the base 10-foot sheet, and that the top bar
 * carries the detail class on the two detail routes while home/season keep their own marker.
 */

const webRoot = (): string => {
  const fromRepo = resolve(process.cwd(), 'apps/web/src');
  return existsSync(fromRepo) ? fromRepo : resolve(process.cwd(), 'src');
};

const sheet = (relative: string): string =>
  readFileSync(resolve(webRoot(), relative), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const seriesCss = (): string => sheet('tv/tvSeries.css');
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

const normalizeSelector = (selector: string): string => selector.replace(/\s+/g, ' ').trim();

/** The declarations of a rule whose selector list contains `selector`, inside `source`. */
const ruleBody = (source: string, selector: string): string => {
  const wanted = normalizeSelector(selector);
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (match[1] ?? '').split(',').map(normalizeSelector);
    if (selectors.includes(wanted)) return match[2] ?? '';
  }
  return '';
};

const phoneSeries = (): string => mediaBlock(seriesCss(), 'max-width: 640px');
const phoneNav = (): string => mediaBlock(navCss(), 'max-width: 640px');

const fontSizes = (source: string): number[] =>
  Array.from(source.matchAll(/font-size:\s*([0-9.]+)px/g), (match) => Number(match[1]));

const LocationProbe = (): ReactElement => {
  const location = useLocation();
  return <span data-testid="loc">{location.pathname}</span>;
};

const renderNav = (route: string): void => {
  render(
    <MemoryRouter initialEntries={[route]}>
      <TvStageProvider>
        <TvSearchProvider>
          <TvTopNav onPick={() => undefined} />
          <LocationProbe />
        </TvSearchProvider>
      </TvStageProvider>
    </MemoryRouter>,
  );
};

afterEach(cleanup);

describe('mobile detail sheet (max-width: 640px)', () => {
  it('makes the series pane the full-viewport scroller under the overlay header, without mask', () => {
    const series = phoneSeries();

    const root = ruleBody(series, '.tv-series');
    expect(root).toMatch(
      /padding:\s*68px var\(--tv-layout-mobile-page-padding-x\) var\(--tv-layout-mobile-content-bottom\)/,
    );
    expect(root).toMatch(/row-gap:\s*18px/);
    expect(root).toMatch(/overflow-y:\s*auto/);
    expect(root).toMatch(/mask-image:\s*none/);

    // Positive: backdrop is full-bleed with the phone blur/scrim treatment.
    expect(ruleBody(series, '.tv-series-backdrop-image')).toMatch(/filter:\s*blur\(18px\)/);
    expect(ruleBody(series, '.tv-series-scrim')).toContain('var(--tv-ink-');
    // Negative: the base desktop sheet keeps its two columns and 64px inset.
    const base = seriesCss().slice(0, seriesCss().indexOf('@media (max-width: 640px)'));
    expect(ruleBody(base, '.tv-series')).toMatch(/padding:\s*48px 64px/);
    expect(ruleBody(base, '.tv-series')).toMatch(/grid-template-columns:\s*minmax\(0, 52fr\)/);
    // The 900px stacked rule stays as it was for tablet widths.
    expect(ruleBody(base, '.tv-series-back')).toMatch(/width:\s*60px/);
    expect(ruleBody(base, '.tv-series-thumb')).toMatch(/flex:\s*0 0 176px/);
  });

  it('positions the round back button in the top-left phone corner at 40px', () => {
    const back = ruleBody(phoneSeries(), '.tv-series-back');
    expect(back).toMatch(/top:\s*12px/);
    expect(back).toMatch(/left:\s*16px/);
    expect(back).toMatch(/width:\s*40px/);
    expect(back).toMatch(/height:\s*40px/);
    expect(back).toMatch(/border-radius:\s*50%/);
    expect(back).toContain('var(--tv-light-20)');
    expect(back).toContain('var(--tv-coal-62)');
    expect(ruleBody(phoneSeries(), '.tv-series-back-icon')).toMatch(/width:\s*20px/);
  });

  it('sets the compact phone type scale and side-by-side situation buttons above the hint', () => {
    const series = phoneSeries();

    expect(ruleBody(series, '.tv-series-info')).toMatch(/gap:\s*10px/);
    expect(ruleBody(series, '.tv-series-info')).toMatch(/padding-top:\s*0/);
    expect(ruleBody(series, '.tv-series-eyebrow')).toMatch(/font-size:\s*13px/);
    expect(ruleBody(series, '.tv-series-eyebrow')).toContain('var(--tv-brand-from)');
    const title = ruleBody(series, '.tv-series-title');
    expect(title).toMatch(/font-size:\s*30px/);
    expect(title).toMatch(/line-height:\s*1\.06/);
    expect(title).toMatch(/-webkit-line-clamp:\s*2/);
    expect(ruleBody(series, '.tv-series-meta')).toMatch(/font-size:\s*14px/);
    expect(ruleBody(series, '.tv-series-synopsis')).toMatch(/font-size:\s*14px/);
    expect(ruleBody(series, '.tv-series-synopsis')).toMatch(/-webkit-line-clamp:\s*3/);
    expect(ruleBody(series, '.tv-series-genre')).toMatch(/font-size:\s*12px/);
    expect(ruleBody(series, '.tv-series-genre')).toMatch(/border-radius:\s*999px/);
    const score = ruleBody(series, '.tv-series-score');
    expect(score).toMatch(/font-size:\s*12px/);
    expect(score).toContain('var(--tv-brand-grad)');

    // Situation row: monitor + removal on one line, hint ordered after both.
    expect(ruleBody(series, '.tv-series-chips')).toMatch(/order:\s*7/);
    expect(ruleBody(series, '.tv-series-removal')).toMatch(/order:\s*8/);
    expect(ruleBody(series, '.tv-series-chip-hint')).toMatch(/order:\s*9/);
    expect(ruleBody(series, '.tv-series-chip-hint')).toMatch(/font-size:\s*12px/);
    const chip = ruleBody(series, '.tv-series-chip');
    expect(chip).toMatch(/font-size:\s*14px/);
    expect(chip).toMatch(/padding:\s*9px 16px/);
    expect(ruleBody(series, ".tv-series-chip[data-active='true']")).toContain(
      'var(--tv-brand-grad)',
    );
    const remove = ruleBody(series, '.tv-series-remove');
    expect(remove).toContain('var(--tv-light-7)');
    expect(remove).toContain('var(--tv-light-20)');

    // Negative: the base sheet keeps the 20px eyebrow and the 48–60px title scale.
    const base = seriesCss().slice(0, seriesCss().indexOf('@media (max-width: 640px)'));
    expect(ruleBody(base, '.tv-series-eyebrow')).toMatch(/font-size:\s*20px/);
    expect(ruleBody(base, '.tv-series-title')).toMatch(/clamp\(40px, 3\.2vw, 60px\)/);
  });

  it('paints compact episode rows with 16:9 thumb, orb and corner action inside the palette', () => {
    const series = phoneSeries();

    expect(ruleBody(series, '.tv-series-episodes-heading')).toMatch(/font-size:\s*20px/);
    expect(ruleBody(series, '.tv-series-legend')).toMatch(/font-size:\s*12px/);

    const item = ruleBody(series, '.tv-series-item');
    expect(item).toMatch(/min-height:\s*0/);
    expect(item).toMatch(/padding:\s*8px/);
    expect(item).toMatch(/gap:\s*10px/);
    expect(item).toMatch(/border:\s*2px solid transparent/);
    expect(item).toMatch(/border-radius:\s*14px/);
    const focus = ruleBody(series, ".tv-series-item[data-focused='true']");
    expect(focus).toContain('var(--tv-light-16)');
    const focusRing = ruleBody(series, ".tv-series-item[data-focused='true']::before");
    expect(focusRing).toMatch(/inset:\s*-2px/);
    expect(focusRing).toMatch(/padding:\s*2px/);
    expect(focusRing).toContain('var(--tv-brand-grad)');

    const thumb = ruleBody(series, '.tv-series-thumb');
    expect(thumb).toMatch(/flex:\s*0 0 clamp\(92px, 26vw, 110px\)/);
    expect(thumb).toMatch(/aspect-ratio:\s*16 \/ 9/);
    expect(thumb).toMatch(/height:\s*auto/);
    expect(thumb).toMatch(/border-radius:\s*10px/);

    expect(ruleBody(series, '.tv-series-item-body')).toMatch(/flex:\s*1 1 auto/);
    expect(ruleBody(series, '.tv-series-item-code')).toMatch(/font-size:\s*12px/);
    expect(ruleBody(series, '.tv-series-item-title')).toMatch(/font-size:\s*15px/);
    expect(ruleBody(series, '.tv-series-item-title')).toMatch(/font-weight:\s*700/);
    expect(ruleBody(series, '.tv-series-status-tag')).toMatch(/font-size:\s*12px/);

    const orb = ruleBody(series, '.tv-series-orb');
    expect(orb).toMatch(/width:\s*44px/);
    expect(orb).toMatch(/height:\s*44px/);
    expect(ruleBody(series, '.tv-series-orb-face')).toMatch(/inset:\s*4px/);
    expect(ruleBody(series, '.tv-series-orb-glyph')).toMatch(/width:\s*18px/);
    expect(ruleBody(series, '.tv-series-orb-minutes')).toMatch(/font-size:\s*16px/);
    expect(ruleBody(series, '.tv-series-orb-unit')).toMatch(/font-size:\s*12px/);

    for (const action of [
      '.tv-series-download',
      '.tv-series-delete',
      '.tv-series-cancel',
      '.tv-series-info-button',
      '.tv-series-monitor',
    ]) {
      const body = ruleBody(series, action);
      expect(body, action).toMatch(/width:\s*36px/);
      expect(body, action).toMatch(/height:\s*36px/);
    }
    expect(ruleBody(series, '.tv-series-download-glyph')).toMatch(/width:\s*16px/);

    // Negative: desktop keeps 176px stills, 64px orbs, 46px corners and the 24px title.
    const base = seriesCss().slice(0, seriesCss().indexOf('@media (max-width: 640px)'));
    expect(ruleBody(base, '.tv-series-orb')).toMatch(/width:\s*64px/);
    expect(base).toMatch(/\.tv-series-download,\s*\.tv-series-info-button\s*\{[^}]*width:\s*46px/);
    expect(ruleBody(base, '.tv-series-item-title')).toMatch(/font-size:\s*24px/);
  });

  it('keeps the 12px font floor and stays on theme tokens inside the phone block', () => {
    const series = phoneSeries();
    expect(series.length).toBeGreaterThan(0);
    const sizes = fontSizes(series);
    expect(sizes.length).toBeGreaterThan(0);
    for (const size of sizes) expect(size).toBeGreaterThanOrEqual(12);
    // No raw hex or rgb paint literals in the phone block: only theme variables.
    expect(series).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(series).not.toMatch(/\brgba?\(/i);
  });
});

describe('mobile detail navigation (max-width: 640px)', () => {
  it('turns the detail header into an overlay gear corner and reuses the bottom pill', () => {
    const nav = phoneNav();

    const bar = ruleBody(nav, '.tv-topnav--detail');
    expect(bar).toMatch(/position:\s*fixed/);
    expect(bar).toMatch(/top:\s*0/);
    expect(bar).toMatch(/left:\s*0/);
    expect(bar).toMatch(/right:\s*0/);
    expect(bar).toMatch(/background:\s*transparent/);
    expect(bar).toMatch(/pointer-events:\s*none/);
    expect(ruleBody(nav, '.tv-topnav--detail .tv-topnav-left')).toMatch(/display:\s*none/);
    expect(ruleBody(nav, '.tv-topnav--detail .tv-topnav-tail')).toMatch(/pointer-events:\s*auto/);
    const gear = ruleBody(nav, '.tv-topnav--detail .tv-topnav-round');
    expect(gear).toMatch(/width:\s*40px/);
    expect(gear).toMatch(/height:\s*40px/);
    expect(gear).toMatch(/pointer-events:\s*auto/);

    for (const home of ['.tv-topnav--home', '.tv-topnav--detail']) {
      const items = ruleBody(nav, `${home} .tv-topnav-items`);
      expect(items, home).toMatch(/position:\s*fixed/);
      expect(items, home).toMatch(/left:\s*var\(--tv-layout-mobile-page-padding-x\)/);
      expect(items, home).toMatch(/right:\s*var\(--tv-layout-mobile-page-padding-x\)/);
      expect(items, home).toMatch(/bottom:\s*var\(--tv-layout-mobile-pill-bottom\)/);
      expect(items, home).toMatch(/border-radius:\s*34px/);
      expect(items, home).toMatch(/pointer-events:\s*auto/);
      const item = ruleBody(nav, `${home} .tv-topnav-item`);
      expect(item, home).toMatch(/flex-direction:\s*column/);
      expect(item, home).toMatch(/height:\s*56px/);
      expect(ruleBody(nav, `${home} .tv-topnav-label`)).toMatch(/font-size:\s*12px/);
      expect(
        ruleBody(nav, `${home} .tv-topnav-item[data-current='true'] .tv-topnav-label`),
      ).toContain('var(--tv-brand-grad)');
      expect(ruleBody(nav, `${home} .tv-topnav-item[data-current='true']::after`)).toMatch(
        /width:\s*22px/,
      );
    }

    // Negative: the base group is centred, not fixed, and other screens keep the icon-only bar.
    const base = navCss().slice(0, navCss().indexOf('@media (max-width: 640px)'));
    expect(ruleBody(base, '.tv-topnav-items')).toMatch(/justify-self:\s*center/);
    expect(ruleBody(base, '.tv-topnav-items')).not.toMatch(/position:\s*fixed/);
    expect(ruleBody(nav, '.tv-topnav-label')).toMatch(/display:\s*none/);
    expect(ruleBody(nav, '.tv-topnav-item')).toMatch(/height:\s*44px/);
    for (const size of fontSizes(nav)) expect(size).toBeGreaterThanOrEqual(12);
  });

  it('marks the detail routes with the detail class and keeps home/season markers separate', () => {
    for (const route of ['/series/2', '/anilist/178083']) {
      cleanup();
      renderNav(route);
      const nav = document.querySelector('[data-tv-topnav]');
      expect(nav?.classList.contains('tv-topnav--detail'), route).toBe(true);
      expect(nav?.classList.contains('tv-topnav--home'), route).toBe(false);
      expect(screen.getAllByRole('button', { name: /Biblioteca|Lançamentos|Buscar/ })).toHaveLength(
        3,
      );
      const library = document.querySelector('[data-tv-topnav-item][data-item-id="library"]');
      expect(library?.getAttribute('data-current'), route).toBe('true');
      const season = document.querySelector('[data-tv-topnav-item][data-item-id="season"]');
      expect(season?.getAttribute('data-current'), route).toBe('false');
    }

    cleanup();
    renderNav('/');
    expect(document.querySelector('[data-tv-topnav]')?.classList.contains('tv-topnav--home')).toBe(
      true,
    );
    expect(
      document.querySelector('[data-tv-topnav]')?.classList.contains('tv-topnav--detail'),
    ).toBe(false);

    cleanup();
    renderNav('/season');
    const seasonNav = document.querySelector('[data-tv-topnav]');
    expect(seasonNav?.classList.contains('tv-topnav--home')).toBe(false);
    expect(seasonNav?.classList.contains('tv-topnav--detail')).toBe(false);
    const seasonItem = document.querySelector('[data-tv-topnav-item][data-item-id="season"]');
    expect(seasonItem?.getAttribute('data-current')).toBe('true');
  });
});
