import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { stubApi } from './api-stub';

/**
 * Phone series detail geometry contract (spec 81), measured in Chromium.
 *
 * `/series/2` with the recorded detail fixture: the anime art is the fixed backdrop, the header is
 * an overlay with round back + gear, the ficha is compact and `Monitorando` / `Remover da
 * biblioteca` share one line, the episodes are compact cards with thumb + body + orb + corner
 * action, and the bottom glass pill carries the three destinations. The desktop case at 1280×800
 * proves the phone rules never leak into the 10-foot two-column screen.
 */

const TARGETS = [
  { name: '436x780', width: 436, height: 780 },
  { name: '390x844', width: 390, height: 844 },
] as const;

const FIXED_NOW = new Date('2026-12-26T15:00:00.000Z');

async function openDetail(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await stubApi(page);
  await page.clock.setFixedTime(FIXED_NOW);
  // Same allowance as the phone shelf: the recorded art is fetched when the network answers and
  // aborted harmlessly otherwise; the geometry assertions read DOM + computed style.
  await page.route('**/file/anilistcdn/**', (route) => route.continue());
  await page.goto('/series/2');
  await page.waitForFunction(() => document.querySelector('[data-tv-splash]') === null);
  await page.locator('.tv-series-item').first().waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelectorAll('.tv-series-item').length >= 4);
  await page.waitForFunction(
    () => document.querySelector('.tv-series-item[data-focused="true"]') !== null,
  );
}

type Box = {
  x: number;
  y: number;
  w: number;
  h: number;
  right: number;
  bottom: number;
  display: string;
  position: string;
  radius: number;
  radiusRaw: string;
  fontSize: number;
  fontWeight: number;
  lineHeight: number;
  color: string;
  backgroundColor: string;
  backgroundImage: string;
  borderColor: string;
  borderWidth: number;
  paddingTop: number;
  paddingRight: number;
  paddingBottom: number;
  paddingLeft: number;
  gap: number;
  overflowY: string;
  maskImage: string;
  textOverflow: string;
  whiteSpace: string;
  flexDirection: string;
  flexBasis: string;
  flexGrow: string;
  aspectRatio: string;
  transform: string;
  backdropFilter: string;
  gridTemplateColumns: string;
  objectFit: string;
  zIndex: string;
  text: string;
} | null;

const boxScript = `
  const box = (el) => {
    if (el === null) return null;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return {
      x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom,
      display: s.display, position: s.position, radius: parseFloat(s.borderRadius),
      radiusRaw: s.borderRadius, fontSize: parseFloat(s.fontSize),
      fontWeight: Number(s.fontWeight), lineHeight: parseFloat(s.lineHeight),
      color: s.color, backgroundColor: s.backgroundColor,
      backgroundImage: s.backgroundImage, borderColor: s.borderTopColor,
      borderWidth: parseFloat(s.borderTopWidth),
      paddingTop: parseFloat(s.paddingTop), paddingRight: parseFloat(s.paddingRight),
      paddingBottom: parseFloat(s.paddingBottom), paddingLeft: parseFloat(s.paddingLeft),
      gap: parseFloat(s.columnGap || s.gap) || 0, overflowY: s.overflowY,
      maskImage: s.maskImage || s.webkitMaskImage, textOverflow: s.textOverflow,
      whiteSpace: s.whiteSpace, textTransform: s.textTransform, flexDirection: s.flexDirection,
      flexBasis: s.flexBasis, flexGrow: s.flexGrow, aspectRatio: s.aspectRatio,
      transform: s.transform, backdropFilter: s.backdropFilter || s.webkitBackdropFilter,
      gridTemplateColumns: s.gridTemplateColumns, objectFit: s.objectFit,
      zIndex: s.zIndex, text: (el.textContent || '').trim().slice(0, 80),
    };
  };
`;

test.describe('phone series detail (spec 81)', () => {
  for (const target of TARGETS) {
    test(`${target.name}: overlay header, bottom pill, compact ficha, episode cards and scroll`, async ({
      page,
    }, testInfo) => {
      test.skip(testInfo.project.name !== '1280x800', 'phone viewport is set per case');
      test.setTimeout(180_000);
      await openDetail(page, target.width, target.height);

      const measured = await page.evaluate(`(() => {
        ${boxScript}
        const doc = document.documentElement;
        const nav = document.querySelector('.tv-topnav');
        const items = Array.from(document.querySelectorAll('.tv-topnav-item'));
        const active = document.querySelector('.tv-topnav-item[data-current="true"]');
        const activeAfter = active === null ? null : getComputedStyle(active, '::after');
        const activeLabel = active === null ? null : active.querySelector('.tv-topnav-label');
        const inactive = items.find((item) => item !== active) || null;
        const genres = Array.from(document.querySelectorAll('.tv-series-genre'));
        const score = document.querySelector('.tv-series-score');
        const chips = Array.from(document.querySelectorAll('.tv-series-chip'));
        const monitor = chips.find((el) => el.getAttribute('data-chip-id') === 'situation:monitor') || null;
        const remove = document.querySelector('[data-tv-remove-series]');
        const cards = Array.from(document.querySelectorAll('.tv-series-item'));
        const focused = document.querySelector('.tv-series-item[data-focused="true"]');
        const other = cards.find((card) => card !== focused) || null;
        const focusedBefore = focused === null ? null : getComputedStyle(focused, '::before');
        const otherBefore = other === null ? null : getComputedStyle(other, '::before');
        const cardInfo = (card) => {
          const orb = card.querySelector('.tv-series-orb');
          const ring = card.querySelector('.tv-series-orb-ring');
          const action = card.querySelector('.tv-series-item > button');
          return {
            box: box(card),
            focused: card.getAttribute('data-focused'),
            state: card.getAttribute('data-episode-state'),
            thumb: box(card.querySelector('.tv-series-thumb')),
            thumbImg: card.querySelector('.tv-series-thumb img') !== null,
            thumbFallback: card.querySelector('.tv-series-thumb-fallback') !== null,
            body: box(card.querySelector('.tv-series-item-body')),
            code: box(card.querySelector('.tv-series-item-code')),
            title: box(card.querySelector('.tv-series-item-title')),
            tag: box(card.querySelector('.tv-series-status-tag')),
            tagTone: card.querySelector('.tv-series-status-tag')?.getAttribute('data-tone') ?? null,
            orb: box(orb),
            orbRing: ring === null ? null : getComputedStyle(ring).backgroundImage,
            orbFace: box(card.querySelector('.tv-series-orb-face')),
            action: box(action),
          };
        };
        return {
          viewport: { width: window.innerWidth, height: window.innerHeight },
          docWidth: doc.scrollWidth,
          docHeight: doc.scrollHeight,
          backdrop: box(document.querySelector('.tv-series-backdrop')),
          backdropImg: document.querySelector('[data-tv-backdrop]')?.getAttribute('src') ?? null,
          scrim: box(document.querySelector('.tv-series-scrim')),
          scrimImage: document.querySelector('.tv-series-scrim') === null ? null :
            getComputedStyle(document.querySelector('.tv-series-scrim')).backgroundImage,
          settingsBackdrop: document.querySelectorAll('[data-testid="tv-settings-backdrop"]').length,
          series: box(document.querySelector('.tv-series')),
          seriesStyle: (() => {
            const el = document.querySelector('.tv-series');
            const s = getComputedStyle(el);
            return { padding: s.padding, paddingTop: parseFloat(s.paddingTop),
              paddingRight: parseFloat(s.paddingRight), paddingBottom: parseFloat(s.paddingBottom),
              paddingLeft: parseFloat(s.paddingLeft), rowGap: s.rowGap, overflowY: s.overflowY,
              mask: s.maskImage || s.webkitMaskImage, scrollHeight: el.scrollHeight,
              clientHeight: el.clientHeight };
          })(),
          nav: box(nav),
          navClass: nav === null ? '' : nav.className,
          brandLeft: box(document.querySelector('.tv-topnav-left')),
          brandMark: box(document.querySelector('.tv-topnav-brand-mark')),
          gear: box(document.querySelector('.tv-topnav-settings')),
          back: box(document.querySelector('.tv-series-back')),
          backIcon: box(document.querySelector('.tv-series-back-icon')),
          pill: box(document.querySelector('.tv-topnav-items')),
          pillItems: items.map(box),
          pillLabels: Array.from(document.querySelectorAll('.tv-topnav-label')).map(box),
          activeId: active?.getAttribute('data-item-id') ?? null,
          activeColor: active === null ? null : getComputedStyle(active).color,
          activeAfter: activeAfter === null ? null : {
            content: activeAfter.content, backgroundImage: activeAfter.backgroundImage,
            width: parseFloat(activeAfter.width), height: parseFloat(activeAfter.height),
          },
          activeLabelImage: activeLabel === null ? null : getComputedStyle(activeLabel).backgroundImage,
          inactiveLabelImage: inactive === null ? null :
            getComputedStyle(inactive.querySelector('.tv-topnav-label')).backgroundImage,
          info: box(document.querySelector('.tv-series-info')),
          infoGap: getComputedStyle(document.querySelector('.tv-series-info')).rowGap,
          eyebrow: box(document.querySelector('.tv-series-eyebrow')),
          title: box(document.querySelector('.tv-series-title')),
          titleClamp: getComputedStyle(document.querySelector('.tv-series-title')).webkitLineClamp,
          meta: box(document.querySelector('.tv-series-meta')),
          genres: genres.map(box),
          score: box(score),
          scoreImage: score === null ? null : getComputedStyle(score).backgroundImage,
          synopsis: box(document.querySelector('.tv-series-synopsis')),
          synopsisClamp: getComputedStyle(document.querySelector('.tv-series-synopsis')).webkitLineClamp,
          monitor: box(monitor),
          monitorImage: monitor === null ? null : getComputedStyle(monitor).backgroundImage,
          remove: box(remove),
          hint: box(document.querySelector('[data-tv-chip-hint]')),
          episodes: box(document.querySelector('.tv-series-episodes')),
          episodesHead: box(document.querySelector('.tv-series-episodes-head')),
          episodesHeading: box(document.querySelector('.tv-series-episodes-heading')),
          legend: box(document.querySelector('.tv-series-legend')),
          list: box(document.querySelector('.tv-series-list')),
          listStyle: (() => {
            const s = getComputedStyle(document.querySelector('.tv-series-list'));
            return { gap: s.rowGap, overflowY: s.overflowY, padding: s.padding };
          })(),
          cards: cards.map(cardInfo),
          focusedBefore: focusedBefore === null ? null : {
            content: focusedBefore.content,
            backgroundImage: focusedBefore.backgroundImage,
            inset: focusedBefore.inset,
          },
          otherBefore: otherBefore === null ? null : { content: otherBefore.content },
        };
      })()`);

      // A1: no horizontal overflow; the detail backdrop is fixed full-viewport art's scrim, not
      // the settings backdrop of the shelf.
      expect(measured.docWidth).toBe(target.width);
      expect(measured.backdrop).toMatchObject({
        x: 0,
        y: 0,
        w: target.width,
        h: target.height,
        position: 'fixed',
      });
      expect(measured.backdropImg).toBeTruthy();
      expect(measured.scrimImage ?? '').toContain('linear-gradient');
      expect(measured.settingsBackdrop).toBe(0);
      expect(measured.series?.x).toBeCloseTo(0, 0);
      expect(measured.series?.y).toBeCloseTo(0, 0);
      expect(measured.series?.w).toBeCloseTo(target.width, 0);
      expect(measured.series?.h).toBeCloseTo(target.height, 0);
      expect(measured.seriesStyle.mask).toBe('none');
      expect(measured.seriesStyle.overflowY).toBe('auto');
      expect(measured.seriesStyle.paddingTop).toBe(68);
      expect(measured.seriesStyle.paddingLeft).toBe(16);
      expect(measured.seriesStyle.paddingRight).toBe(16);
      expect(measured.seriesStyle.paddingBottom).toBeGreaterThanOrEqual(104);
      expect(measured.seriesStyle.scrollHeight).toBeGreaterThan(measured.seriesStyle.clientHeight);

      // A1: overlay header has no brand, round back left and round gear right.
      expect(measured.navClass).toContain('tv-topnav--detail');
      expect(measured.navClass).not.toContain('tv-topnav--home');
      expect(measured.nav?.position).toBe('fixed');
      expect(measured.nav?.y).toBe(0);
      expect(measured.brandLeft?.display).toBe('none');
      expect(measured.brandMark?.w ?? 0).toBe(0);
      expect(measured.back?.x).toBeCloseTo(16, 0);
      expect(measured.back?.y).toBeCloseTo(12, 0);
      expect(measured.back?.w).toBeCloseTo(40, 0);
      expect(measured.back?.h).toBeCloseTo(40, 0);
      expect(measured.back?.radiusRaw).toMatch(/50%|999px/);
      expect(measured.backIcon?.w).toBeLessThanOrEqual(22);
      expect(measured.gear?.w).toBeGreaterThanOrEqual(40);
      expect(measured.gear?.h).toBeGreaterThanOrEqual(40);
      expect(measured.gear?.y).toBeLessThanOrEqual(16);
      expect(measured.gear?.right).toBeCloseTo(target.width - 16, 0);
      expect(measured.gear?.radius).toBeGreaterThanOrEqual(999);
      expect(measured.back!.right).toBeLessThan(measured.gear!.x);

      // A1/A4: floating glass pill at the bottom, 3 stacked tabs, Biblioteca active.
      expect(measured.pill?.position).toBe('fixed');
      expect(measured.pill?.x).toBeCloseTo(16, 0);
      expect(measured.pill?.w).toBeCloseTo(target.width - 32, 0);
      expect(measured.pill?.bottom).toBeCloseTo(target.height - 16, 0);
      expect(measured.pill?.radius).toBeGreaterThanOrEqual(32);
      expect(measured.pill?.backdropFilter ?? '').toContain('blur');
      expect(measured.pillItems).toHaveLength(3);
      for (const item of measured.pillItems) {
        expect(item?.flexDirection).toBe('column');
        expect(item?.h).toBeGreaterThanOrEqual(52);
      }
      expect(measured.pillLabels).toHaveLength(3);
      for (const label of measured.pillLabels) {
        expect(label?.display).not.toBe('none');
        expect(label?.fontSize).toBeGreaterThanOrEqual(12);
      }
      expect(measured.activeId).toBe('library');
      expect(measured.activeColor).toBe('rgb(234, 240, 248)');
      expect(measured.activeAfter?.content).not.toBe('none');
      expect(measured.activeAfter?.backgroundImage ?? '').toContain('linear-gradient');
      expect(measured.activeAfter?.width).toBeGreaterThan(0);
      expect(measured.activeLabelImage ?? '').toContain('linear-gradient');
      expect(measured.inactiveLabelImage ?? '').not.toContain('linear-gradient');

      // A2: 16px margins, compact type scale, genre + score pills on one line.
      expect(measured.info?.x).toBeCloseTo(16, 0);
      expect(measured.info?.w).toBeCloseTo(target.width - 32, 0);
      expect(parseFloat(String(measured.infoGap))).toBeLessThanOrEqual(12);
      expect(measured.eyebrow?.text).toBe('TV · em exibição');
      expect(measured.eyebrow?.textTransform).toBe('uppercase');
      expect(measured.eyebrow?.fontSize).toBeCloseTo(13, 0);
      expect(measured.eyebrow?.color).toBe('rgb(255, 77, 141)');
      expect(measured.title?.text).toBe('Tokyo Revengers: Santen Sensou-hen');
      expect(measured.title?.fontSize).toBeCloseTo(30, 0);
      expect(measured.title?.fontWeight).toBeGreaterThanOrEqual(700);
      expect(measured.title?.lineHeight).toBeLessThanOrEqual(34);
      expect(measured.title?.h).toBeLessThanOrEqual(measured.title!.fontSize * 2.2);
      expect(measured.title?.color).toBe('rgb(234, 240, 248)');
      expect(measured.titleClamp).toBe('2');
      expect(measured.meta?.fontSize).toBeCloseTo(14, 0);
      expect(measured.meta?.text).toContain('LIDENFILMS');
      expect(measured.meta?.color).toBe('rgb(159, 180, 205)');
      expect(measured.genres).toHaveLength(4);
      for (const genre of measured.genres) {
        expect(genre?.fontSize).toBeCloseTo(12, 0);
        expect(genre?.radius).toBeGreaterThanOrEqual(999);
        expect(genre?.borderWidth).toBeGreaterThan(0);
        expect(genre?.backgroundImage).toBe('none');
        expect(genre?.backgroundColor).toMatch(/rgba\(255, 255, 255, 0\.0[0-9]\)/);
      }
      expect(measured.score?.text).toBe('★ 7.7');
      expect(measured.score?.fontSize).toBeCloseTo(12, 0);
      expect(measured.scoreImage ?? '').toContain('linear-gradient');
      // All four genres + score fit the same line on both phone widths.
      const firstGenreY = measured.genres[0]!.y;
      expect(Math.abs(measured.score!.y - firstGenreY)).toBeLessThanOrEqual(2);
      expect(measured.score!.x).toBeGreaterThan(measured.genres[3]!.right - 1);
      expect(measured.synopsis?.fontSize).toBeCloseTo(14, 0);
      expect(measured.synopsisClamp).toBe('3');
      expect(measured.synopsis?.text).toContain('Sequel to Tokyo Revengers');
      expect(measured.synopsis?.y).toBeGreaterThanOrEqual(
        Math.max(...measured.genres.map((genre) => genre!.bottom), measured.score!.bottom),
      );

      // A2: monitor + removal share one line; hint sits below both.
      expect(measured.monitor?.fontSize).toBeCloseTo(14, 0);
      expect(measured.remove?.fontSize).toBeCloseTo(14, 0);
      expect(measured.monitorImage ?? '').toContain('linear-gradient');
      expect(measured.remove?.backgroundImage ?? '').not.toContain('linear-gradient');
      expect(measured.remove?.borderWidth).toBeGreaterThanOrEqual(1);
      expect(measured.remove?.backgroundColor).toMatch(/rgba\(255, 255, 255, 0\.0[0-9]\)/);
      expect(measured.remove?.x).toBeGreaterThan(measured.monitor!.right);
      expect(measured.remove!.x - measured.monitor!.right).toBeLessThanOrEqual(12);
      expect(Math.abs(measured.remove!.y - measured.monitor!.y)).toBeLessThanOrEqual(1);
      expect(measured.monitor!.h).toBeGreaterThanOrEqual(32);
      expect(measured.monitor!.h).toBeLessThanOrEqual(44);
      expect(measured.monitor?.text).toBe('Monitorando');
      expect(measured.remove?.text).toBe('Remover da biblioteca');
      expect(measured.hint?.fontSize).toBeCloseTo(12, 0);
      expect(measured.hint?.color).toBe('rgb(159, 180, 205)');
      expect(measured.hint?.text).toBe('monitora os novos episódios da série');
      expect(measured.hint!.y).toBeGreaterThanOrEqual(
        Math.max(measured.monitor!.bottom, measured.remove!.bottom),
      );
      expect(measured.hint!.y - measured.monitor!.bottom).toBeLessThanOrEqual(14);

      // A3: episodes heading + legend, compact cards.
      expect(measured.episodesHeading?.fontSize).toBeCloseTo(20, 0);
      expect(measured.episodesHeading?.x).toBeCloseTo(16, 0);
      expect(measured.legend?.fontSize).toBeCloseTo(12, 0);
      expect(measured.legend?.right).toBeCloseTo(target.width - 16, 0);
      expect(measured.episodesHead?.bottom).toBeLessThan(measured.cards[0]!.box!.y);

      expect(measured.cards.length).toBeGreaterThanOrEqual(4);
      const tagTexts = new Set<string>();
      for (const card of measured.cards) {
        expect(card.box?.x).toBeCloseTo(16, 0);
        expect(card.box?.w).toBeCloseTo(target.width - 32, 0);
        expect(card.box?.radius).toBeCloseTo(14, 0);
        expect(card.box?.paddingTop).toBeCloseTo(8, 0);
        expect(card.box?.paddingLeft).toBeCloseTo(8, 0);
        expect(card.box?.backgroundImage).toContain('linear-gradient');
        expect(card.thumb?.w).toBeGreaterThanOrEqual(92);
        expect(card.thumb?.w).toBeLessThanOrEqual(110.5);
        expect(card.thumb!.w / card.thumb!.h).toBeGreaterThan(1.7);
        expect(card.thumb!.w / card.thumb!.h).toBeLessThan(1.85);
        expect(card.thumb?.radius).toBeCloseTo(10, 0);
        expect(card.thumbImg || card.thumbFallback).toBe(true);
        expect(Number(card.body?.flexGrow)).toBeGreaterThanOrEqual(1);
        expect(card.body!.x).toBeGreaterThan(card.thumb!.right);
        expect(card.code?.fontSize).toBeCloseTo(12, 0);
        expect(card.code?.text).toMatch(/^S04E\d+$/);
        expect(card.title?.fontSize).toBeCloseTo(15, 0);
        expect(card.title?.fontWeight).toBeGreaterThanOrEqual(700);
        expect(card.title?.text).toMatch(/^Episódio \d+$/);
        expect(card.tag?.fontSize).toBeCloseTo(12, 0);
        expect(card.tag?.radius).toBeGreaterThanOrEqual(999);
        expect(card.tag?.borderWidth).toBeGreaterThanOrEqual(1);
        expect(card.tag?.text.length).toBeGreaterThan(0);
        tagTexts.add(card.tag!.text);
        expect(card.orb?.w).toBeCloseTo(44, 0);
        expect(card.orb?.h).toBeCloseTo(44, 0);
        expect(card.orbRing ?? '').toContain('conic-gradient');
        expect(card.orbFace?.w).toBeLessThan(card.orb!.w);
        expect(card.action?.w).toBeCloseTo(36, 0);
        expect(card.action?.h).toBeCloseTo(36, 0);
        expect(card.action?.radius).toBeGreaterThanOrEqual(card.action!.w / 2);
        // Everything stays inside the card's box and ordered left → right.
        expect(card.orb!.x).toBeGreaterThanOrEqual(card.body!.x);
        expect(card.action!.x).toBeGreaterThanOrEqual(card.orb!.right - 1);
        expect(card.action!.right).toBeLessThanOrEqual(card.box!.right - 4);
        expect(card.orb!.y).toBeGreaterThanOrEqual(card.box!.y);
        expect(card.orb!.bottom).toBeLessThanOrEqual(card.box!.bottom);
      }
      // Positive: the fixture exercises several states (downloading, failed, ready, upcoming).
      expect(tagTexts.size).toBeGreaterThanOrEqual(2);
      // Focused card: gradient outline + glow, exactly one focused row; others carry no outline.
      expect(measured.cards.filter((card) => card.focused === 'true')).toHaveLength(1);
      expect(measured.focusedBefore?.content).not.toBe('none');
      expect(measured.focusedBefore?.backgroundImage ?? '').toContain('linear-gradient');
      expect(measured.focusedBefore?.inset).toBe('-2px');
      expect(measured.otherBefore?.content).toBe('none');
      expect(measured.cards.filter((card) => card.focused === 'true').length).not.toBe(
        measured.cards.length,
      );

      // BEFORE scrolling, the long list continues below the fold.
      const before = await page.evaluate(`(() => {
        ${boxScript}
        const cards = Array.from(document.querySelectorAll('.tv-series-item'));
        const last = box(cards[cards.length - 1]);
        const pill = box(document.querySelector('.tv-topnav-items'));
        return { last, pill };
      })()`);
      expect(before.last!.bottom).toBeGreaterThan(target.height);

      // DURING: scroll the page pane to the end; the last card clears the fixed pill.
      await page.evaluate(() => {
        const pane = document.querySelector<HTMLElement>('.tv-series');
        if (pane !== null) pane.scrollTop = pane.scrollHeight;
      });
      await page.waitForTimeout(150);
      const afterScroll = await page.evaluate(`(() => {
        ${boxScript}
        const cards = Array.from(document.querySelectorAll('.tv-series-item'));
        const last = box(cards[cards.length - 1]);
        return {
          last,
          pill: box(document.querySelector('.tv-topnav-items')),
          back: box(document.querySelector('.tv-series-back')),
          gear: box(document.querySelector('.tv-topnav-settings')),
          docWidth: document.documentElement.scrollWidth,
        };
      })()`);
      expect(afterScroll.last!.bottom).toBeLessThanOrEqual(afterScroll.pill!.y - 8);
      expect(afterScroll.last!.bottom).toBeGreaterThan(0);
      expect(afterScroll.pill?.bottom).toBeCloseTo(target.height - 16, 0);
      expect(afterScroll.back?.y).toBeCloseTo(12, 0);
      expect(afterScroll.gear?.y).toBeLessThanOrEqual(16);
      expect(afterScroll.docWidth).toBe(target.width);

      // AFTER: the bottom «Biblioteca» tab returns to the shelf, whose fixed spec 80 backdrop
      // stays the only full-viewport backdrop and whose pill keeps Biblioteca active.
      await page.locator('[data-tv-topnav-item][data-item-id="library"]').click();
      await page.waitForURL('**/');
      await page.waitForFunction(
        () =>
          document.querySelector('.tv-topnav')?.classList.contains('tv-topnav--home') === true &&
          document.querySelector('[data-tv-splash]') === null,
      );
      await page.locator('#tv-section-library .tv-tile-slot').first().waitFor({ state: 'visible' });
      const home = await page.evaluate(`(() => {
        ${boxScript}
        return {
          navClass: document.querySelector('.tv-topnav')?.className ?? '',
          pill: box(document.querySelector('.tv-topnav-items')),
          activeId: document.querySelector('.tv-topnav-item[data-current="true"]')?.getAttribute('data-item-id') ?? null,
          settingsBackdrop: document.querySelectorAll('[data-testid="tv-settings-backdrop"]').length,
          seriesBackdrop: document.querySelectorAll('.tv-series-backdrop').length,
          docWidth: document.documentElement.scrollWidth,
        };
      })()`);
      expect(home.navClass).not.toContain('tv-topnav--detail');
      expect(home.navClass).toContain('tv-topnav--home');
      expect(home.pill?.position).toBe('fixed');
      expect(home.pill?.bottom).toBeCloseTo(target.height - 16, 0);
      expect(home.activeId).toBe('library');
      expect(home.settingsBackdrop).toBe(1);
      expect(home.seriesBackdrop).toBe(0);
      expect(home.docWidth).toBe(target.width);
    });
  }

  test('1280x800: the phone detail rules never leak into the 10-foot two-column screen', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== '1280x800', 'desktop check runs once');
    test.setTimeout(120_000);
    await openDetail(page, 1280, 800);

    const desktop = await page.evaluate(`(() => {
      ${boxScript}
      const shell = document.querySelector('.tv-topnav');
      const items = document.querySelector('.tv-topnav-items');
      const label = document.querySelector('.tv-topnav-label');
      const series = document.querySelector('.tv-series');
      const seriesStyle = getComputedStyle(series);
      const title = document.querySelector('.tv-series-title');
      const thumb = document.querySelector('.tv-series-thumb');
      const orb = document.querySelector('.tv-series-orb');
      const action = document.querySelector('.tv-series-item > button');
      const heading = document.querySelector('.tv-series-episodes-heading');
      const itemTitle = document.querySelector('.tv-series-item-title');
      return {
        docWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        navClass: shell?.className ?? '',
        nav: box(shell),
        items: box(items),
        itemsPosition: items === null ? null : getComputedStyle(items).position,
        label: box(label),
        brandWordmark: box(document.querySelector('.tv-topnav-brand-wordmark')),
        brandMark: box(document.querySelector('.tv-topnav-brand-mark')),
        gear: box(document.querySelector('.tv-topnav-settings')),
        series: box(series),
        seriesPadding: seriesStyle.padding,
        seriesColumns: seriesStyle.gridTemplateColumns,
        seriesOverflowY: seriesStyle.overflowY,
        back: box(document.querySelector('.tv-series-back')),
        info: box(document.querySelector('.tv-series-info')),
        titleFont: parseFloat(getComputedStyle(title).fontSize),
        thumb: box(thumb),
        orb: box(orb),
        action: box(action),
        headingFont: parseFloat(getComputedStyle(heading).fontSize),
        itemTitleFont: parseFloat(getComputedStyle(itemTitle).fontSize),
      };
    })()`);

    expect(desktop.docWidth).toBe(desktop.innerWidth);
    // The bar stays a row above the page, not a phone overlay with a bottom pill.
    expect(desktop.nav?.position).toBe('relative');
    expect(desktop.nav?.h).toBeCloseTo(88, 0);
    expect(desktop.itemsPosition).not.toBe('fixed');
    expect(desktop.label?.display).not.toBe('none');
    expect(desktop.brandWordmark?.w).toBeGreaterThan(0);
    expect(desktop.brandMark?.w ?? 0).toBe(0);
    expect(desktop.gear?.w).toBeCloseTo(48, 0);
    // The detail screen keeps its two columns, 48/64 insets and desktop scale.
    expect(desktop.series?.y).toBeCloseTo(88, 0);
    expect(desktop.series?.h).toBeCloseTo(800 - 88, 0);
    expect(desktop.seriesPadding).toBe('48px 64px');
    expect(desktop.seriesColumns.split(' ').length).toBeGreaterThanOrEqual(2);
    expect(desktop.seriesOverflowY).toBe('hidden');
    expect(desktop.back?.w).toBeCloseTo(60, 0);
    expect(desktop.info?.x).toBeCloseTo(64, 0);
    expect(desktop.titleFont).toBeGreaterThanOrEqual(40);
    expect(desktop.thumb?.w).toBeCloseTo(176, 0);
    expect(desktop.orb?.w).toBeCloseTo(64, 0);
    expect(desktop.action?.w).toBeCloseTo(46, 0);
    expect(desktop.headingFont).toBeCloseTo(30, 0);
    expect(desktop.itemTitleFont).toBeCloseTo(24, 0);
  });
});
