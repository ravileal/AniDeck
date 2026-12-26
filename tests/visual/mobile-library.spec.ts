import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { stubApi } from './api-stub';

/**
 * Phone home/library geometry contract (spec 79), measured in Chromium.
 *
 * The repo's visual runner is desktop-shaped (1280–3840); these cases set their own phone
 * viewports inside the default project and are skipped in the other three so `pnpm visual` does not
 * measure the same phone four times. The fixture injects five series with a recent episode and a
 * half-watched episode, so the hero earns its five dots, the episode row overflows and the library
 * covers overflow the horizontal shelf.
 */

const TARGETS = [
  { name: '436x780', width: 436, height: 780 },
  { name: '390x844', width: 390, height: 844 },
] as const;

const FIXED_NOW = new Date('2026-12-26T15:00:00.000Z');

function episodeFor(seriesId: number, daysBack: number) {
  const at = new Date(Date.UTC(2026, 11, 25 - daysBack, 16, 23, 0)).toISOString();
  return {
    id: 9000 + seriesId,
    seriesId,
    season: 4,
    number: 13,
    title: `Episódio ${String(seriesId)}`,
    airDate: at,
    hasFile: true,
    filePath: null,
    watched: false,
    progress: { positionSeconds: 720, durationSeconds: 1469, watched: false },
    thumbUrl: null,
  };
}

async function openPhoneShelf(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await stubApi(page);
  await page.clock.setFixedTime(FIXED_NOW);
  for (const [index, id] of [3, 4, 5, 6].entries()) {
    await page.route(`**/api/v1/series/${String(id)}/episodes*`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([episodeFor(id, index + 1)]),
      }),
    );
  }
  await page.route('**/api/v1/series/2/episodes*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([episodeFor(2, 0)]),
    }),
  );
  await page.route('**/file/anilistcdn/**', (route) => route.continue());
  await page.goto('/');
  await page.locator('.tv-continue-card').first().waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector('[data-tv-splash]') === null);
  await page.waitForFunction(() => {
    const dots = document.querySelectorAll('.tv-continue-dot');
    return (
      dots.length >= 5 && document.querySelectorAll('#tv-section-library .tv-tile-slot').length >= 4
    );
  });
}

test.describe('phone home/library (spec 79)', () => {
  for (const target of TARGETS) {
    test(`${target.name}: bottom nav, hero, recent carousel and library shelf fit without overflow`, async ({
      page,
    }, testInfo) => {
      test.skip(testInfo.project.name !== '1280x800', 'phone viewport is set per case');
      test.setTimeout(120_000);
      await openPhoneShelf(page, target.width, target.height);

      // BEFORE: no horizontal document overflow at any phone width.
      expect(
        await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        })),
      ).toEqual({ scrollWidth: target.width, innerWidth: target.width });

      const nav = await page.evaluate(() => {
        const rect = (el: Element | null) => {
          if (el === null) return null;
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          return {
            x: r.x,
            y: r.y,
            w: r.width,
            h: r.height,
            bottom: r.bottom,
            right: r.right,
            display: s.display,
            position: s.position,
            radius: parseFloat(s.borderRadius),
            fontSize: parseFloat(s.fontSize),
            flexDirection: s.flexDirection,
            backdrop: s.backdropFilter || s.webkitBackdropFilter,
            backgroundImage: s.backgroundImage,
            color: s.color,
          };
        };
        const items = Array.from(document.querySelectorAll<HTMLElement>('.tv-topnav-item'));
        const active = document.querySelector<HTMLElement>('.tv-topnav-item[data-current="true"]');
        const activeAfter = active === null ? null : getComputedStyle(active, '::after');
        const activeLabel = active?.querySelector<HTMLElement>('.tv-topnav-label') ?? null;
        const inactiveLabel =
          items[0] !== active
            ? items[0]?.querySelector('.tv-topnav-label')
            : items[1]?.querySelector('.tv-topnav-label');
        return {
          nav: rect(document.querySelector('.tv-topnav')),
          pill: rect(document.querySelector('.tv-topnav-items')),
          brandMark: rect(document.querySelector('.tv-topnav-brand-mark')),
          wordmark: rect(document.querySelector('.tv-topnav-brand-wordmark')),
          gear: rect(document.querySelector('.tv-topnav-settings')),
          items: items.map((el) => rect(el)),
          labels: Array.from(document.querySelectorAll('.tv-topnav-label')).map((el) => rect(el)),
          activeColor: active === null ? null : getComputedStyle(active).color,
          activeAfter:
            activeAfter === null
              ? null
              : {
                  content: activeAfter.content,
                  backgroundImage: activeAfter.backgroundImage,
                  width: parseFloat(activeAfter.width),
                  height: parseFloat(activeAfter.height),
                },
          activeLabel: activeLabel === null ? null : rect(activeLabel),
          activeLabelImage:
            activeLabel === null ? null : getComputedStyle(activeLabel).backgroundImage,
          inactiveLabelImage:
            inactiveLabel === null ? null : getComputedStyle(inactiveLabel).backgroundImage,
        };
      });

      // A4: header = brand mark left + 40px circular glass gear right, transparent bar.
      expect(nav.brandMark?.display).toBe('block');
      expect(nav.brandMark?.h).toBeCloseTo(28, 0);
      expect(nav.brandMark!.x).toBeLessThanOrEqual(18);
      expect(nav.wordmark?.display).toBe('none');
      expect(nav.gear?.w).toBeGreaterThanOrEqual(40);
      expect(nav.gear?.h).toBeGreaterThanOrEqual(40);
      expect(nav.gear?.radius).toBeGreaterThanOrEqual(999);
      expect(nav.gear!.right).toBeGreaterThanOrEqual(target.width - 20);
      expect(nav.nav?.h).toBeLessThanOrEqual(68);

      // A4: floating glass pill at the bottom, 16px side/bottom margins, 3 stacked tabs.
      expect(nav.pill?.position).toBe('fixed');
      expect(nav.pill?.x).toBeCloseTo(16, 0);
      expect(nav.pill?.w).toBeGreaterThanOrEqual(target.width - 34);
      expect(nav.pill?.bottom).toBeCloseTo(target.height - 16, 0);
      expect(nav.pill?.radius).toBeGreaterThanOrEqual(32);
      expect(nav.pill?.backdrop ?? '').toContain('blur');
      expect(nav.items).toHaveLength(3);
      for (const item of nav.items) {
        expect(item?.flexDirection).toBe('column');
        expect(item?.h).toBeGreaterThanOrEqual(52);
      }
      expect(nav.labels).toHaveLength(3);
      for (const label of nav.labels) {
        expect(label?.display).not.toBe('none');
        expect(label?.fontSize).toBeGreaterThanOrEqual(12);
      }
      expect(nav.activeColor).toBe('rgb(234, 240, 248)');
      expect(nav.activeAfter?.content).not.toBe('none');
      expect(nav.activeAfter?.backgroundImage ?? '').toContain('linear-gradient');
      expect(nav.activeAfter?.width).toBeGreaterThan(0);
      expect(nav.activeLabelImage ?? '').toContain('linear-gradient');
      // Negative: an inactive tab never wears the gradient word.
      expect(nav.inactiveLabelImage ?? '').not.toContain('linear-gradient');

      const hero = await page.evaluate(() => {
        const rect = (el: Element | null) => {
          if (el === null) return null;
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          return {
            x: r.x,
            y: r.y,
            w: r.width,
            h: r.height,
            right: r.right,
            bottom: r.bottom,
            display: s.display,
            radius: parseFloat(s.borderRadius),
            fontSize: parseFloat(s.fontSize),
            lineHeight: parseFloat(s.lineHeight),
            whiteSpace: s.whiteSpace,
            textOverflow: s.textOverflow,
            position: s.position,
            color: s.color,
          };
        };
        const card = document.querySelector<HTMLElement>('.tv-continue-card');
        const cardBefore = card === null ? null : getComputedStyle(card, '::before');
        const title = document.querySelector<HTMLElement>('.tv-continue-title');
        const dots = Array.from(document.querySelectorAll<HTMLElement>('.tv-continue-dot'));
        const arrows = Array.from(document.querySelectorAll<HTMLElement>('.tv-continue-arrow'));
        const bar = document.querySelector<HTMLElement>('.tv-continue-bar');
        const fill = document.querySelector<HTMLElement>('.tv-continue-fill');
        return {
          card: rect(card),
          cardBefore:
            cardBefore === null
              ? null
              : {
                  content: cardBefore.content,
                  padding: parseFloat(cardBefore.paddingTop),
                  backgroundImage: cardBefore.backgroundImage,
                  opacity: cardBefore.opacity,
                },
          title: rect(title),
          eyebrow: document.querySelector('.tv-continue-eyebrow')?.textContent ?? '',
          episode: document.querySelector('.tv-continue-episode')?.textContent ?? '',
          dots: dots.map((el) => rect(el)),
          dotColors: dots.map((el) => getComputedStyle(el).backgroundColor),
          arrows: arrows.map((el) => rect(el)),
          bar: rect(bar),
          fillWidth: fill?.getBoundingClientRect().width ?? 0,
          cardWidth: card?.getBoundingClientRect().width ?? 0,
        };
      });

      // A1: 16px margins, 22px radius, always-on gradient frame, 4:3 art.
      // The focused card scales 1.005, so the layout margin of 16px reads ~15px on screen.
      expect(hero.card!.x).toBeGreaterThanOrEqual(14.5);
      expect(hero.card!.x).toBeLessThanOrEqual(20);
      expect(hero.card!.right).toBeLessThanOrEqual(target.width - 14.5);
      expect(hero.card!.radius).toBeCloseTo(22, 0);
      const ratio = hero.card!.h / hero.card!.w;
      expect(ratio).toBeGreaterThan(0.7);
      expect(ratio).toBeLessThan(0.8);
      expect(hero.cardBefore?.content).not.toBe('none');
      expect(hero.cardBefore?.backgroundImage ?? '').toContain('linear-gradient');
      expect(hero.cardBefore?.padding).toBeGreaterThanOrEqual(2);
      expect(hero.cardBefore?.padding).toBeLessThanOrEqual(3);
      expect(hero.cardBefore?.opacity).toBe('1');

      // A1: one-line title, metadata, episode line, thin bar and 5 centered dots inside the card.
      expect(hero.title?.whiteSpace).toBe('nowrap');
      expect(hero.title?.textOverflow).toBe('ellipsis');
      expect(hero.title!.h).toBeLessThan(hero.title!.fontSize * 1.6);
      expect(hero.title!.fontSize).toBeGreaterThanOrEqual(22);
      expect(hero.eyebrow).toMatch(/^TV · 2026 · 13 EPS$/i);
      expect(hero.episode).toMatch(/^S04E13 · faltam \d+ min$/);
      expect(hero.bar?.h).toBeGreaterThanOrEqual(3);
      expect(hero.bar?.h).toBeLessThanOrEqual(6);
      expect(hero.fillWidth).toBeGreaterThan(0);
      expect(hero.dots).toHaveLength(5);
      for (const dot of hero.dots) {
        expect(dot!.x).toBeGreaterThanOrEqual(hero.card!.x);
        expect(dot!.right).toBeLessThanOrEqual(hero.card!.right);
        expect(dot!.y).toBeGreaterThanOrEqual(hero.card!.y);
        expect(dot!.bottom).toBeLessThanOrEqual(hero.card!.bottom);
      }
      const dotCenter = (hero.dots[0]!.x + hero.dots[4]!.right) / 2;
      expect(Math.abs(dotCenter - (hero.card!.x + hero.card!.w / 2))).toBeLessThanOrEqual(4);
      expect(hero.dotColors[0]).toBe('rgb(255, 77, 141)');
      // Negative: only the active dot takes the accent fill.
      expect(hero.dotColors.slice(1).every((color) => color !== 'rgb(255, 77, 141)')).toBe(true);
      expect(hero.arrows).toHaveLength(2);
      for (const arrow of hero.arrows) {
        expect(arrow?.w).toBeGreaterThanOrEqual(34);
        expect(arrow!.x).toBeGreaterThanOrEqual(hero.card!.x);
        expect(arrow!.right).toBeLessThanOrEqual(hero.card!.right);
      }

      const recent = await page.evaluate(() => {
        const info = (el: Element | null) => {
          if (el === null) return null;
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          return {
            x: r.x,
            y: r.y,
            w: r.width,
            h: r.height,
            right: r.right,
            bottom: r.bottom,
            display: s.display,
            radius: parseFloat(s.borderRadius),
            fontSize: parseFloat(s.fontSize),
            backgroundColor: s.backgroundColor,
          };
        };
        const section = document.querySelector<HTMLElement>('#tv-section-recent');
        const row = section?.querySelector<HTMLElement>('.tv-home-row') ?? null;
        const slots = Array.from(section?.querySelectorAll<HTMLElement>('.tv-episode-slot') ?? []);
        const firstTile = slots[0]?.querySelector<HTMLElement>('.tv-episode-tile') ?? null;
        const badge = slots[0]?.querySelector<HTMLElement>('.tv-tile-badge') ?? null;
        return {
          heading: info(section?.querySelector('.tv-home-heading') ?? null),
          paddingLeft: row === null ? null : parseFloat(getComputedStyle(row).paddingLeft),
          paddingRight: row === null ? null : parseFloat(getComputedStyle(row).paddingRight),
          overflowX: row === null ? null : getComputedStyle(row).overflowX,
          slots: slots.map(info),
          tile: info(firstTile),
          badge: info(badge),
          badgeText: badge?.textContent ?? '',
          series: slots[0]?.querySelector('.tv-episode-series')?.textContent ?? '',
          code: slots[0]?.querySelector('.tv-episode-code')?.textContent ?? '',
          metaDisplay:
            slots[0] === undefined
              ? null
              : getComputedStyle(
                  slots[0].querySelector('.tv-episode-tile .tv-tile-meta') ?? slots[0],
                ).display,
          rowArrows: Array.from(document.querySelectorAll<HTMLElement>('.tv-row-arrow')).map(
            (el) => getComputedStyle(el).display,
          ),
          docWidth: document.documentElement.scrollWidth,
        };
      });

      // A2: 16px row margins, card 170–190 × ~148 at 436, 14px radius, 2 full cards + peek.
      expect(recent.heading?.fontSize).toBeGreaterThanOrEqual(16);
      expect(recent.paddingLeft).toBe(16);
      expect(recent.paddingRight).toBe(16);
      expect(recent.overflowX).toBe('auto');
      expect(recent.tile?.radius).toBeCloseTo(14, 0);
      if (target.width === 436) {
        expect(recent.tile!.w).toBeGreaterThanOrEqual(170);
        expect(recent.tile!.w).toBeLessThanOrEqual(190);
        expect(recent.tile!.h).toBeGreaterThanOrEqual(138);
        expect(recent.tile!.h).toBeLessThanOrEqual(155);
      } else {
        expect(recent.tile!.w).toBeGreaterThanOrEqual(155);
        expect(recent.tile!.h).toBeGreaterThanOrEqual(125);
      }
      // Two whole cards fit and a third is peeking on the right.
      const second = recent.slots[1]!;
      const third = recent.slots[2]!;
      expect(second.right).toBeLessThanOrEqual(target.width);
      expect(third.x).toBeLessThan(target.width - 8);
      expect(third.x).toBeGreaterThan(second.right);
      expect(recent.slots.length).toBeGreaterThanOrEqual(5);
      expect(recent.badge?.radius).toBeGreaterThanOrEqual(999);
      expect(recent.badgeText).toBe('ontem');
      expect(recent.badge?.backgroundColor).toMatch(/rgba\(0, 0, 0, 0\.\d+\)/);
      expect(recent.badge?.fontSize).toBeGreaterThanOrEqual(12);
      expect(recent.series.length).toBeGreaterThan(0);
      expect(recent.code).toBe('S04E13');
      // Negative: the third text line (episode title) and the row arrows are not painted.
      expect(recent.metaDisplay).toBe('none');
      expect(recent.rowArrows.length).toBeGreaterThan(0);
      expect(recent.rowArrows.every((display) => display === 'none')).toBe(true);
      expect(recent.docWidth).toBe(target.width);

      const library = await page.evaluate(() => {
        const info = (el: Element | null) => {
          if (el === null) return null;
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          return {
            x: r.x,
            y: r.y,
            w: r.width,
            h: r.height,
            right: r.right,
            bottom: r.bottom,
            display: s.display,
            position: s.position,
            radius: parseFloat(s.borderRadius),
            fontSize: parseFloat(s.fontSize),
            paddingLeft: parseFloat(s.paddingLeft),
            color: s.color,
            backgroundImage: s.backgroundImage,
            overflowX: s.overflowX,
          };
        };
        const section = document.querySelector<HTMLElement>('#tv-section-library');
        const grid = section?.querySelector<HTMLElement>('.tv-library-grid') ?? null;
        const slots = Array.from(section?.querySelectorAll<HTMLElement>('.tv-tile-slot') ?? []);
        const tiles = slots.map((slot) => {
          const thumb = slot.querySelector<HTMLElement>('.tv-tile-thumb');
          const title = slot.querySelector<HTMLElement>('.tv-tile-title');
          const submeta = slot.querySelector<HTMLElement>('.tv-tile-submeta');
          return {
            slot: info(slot),
            thumb: info(thumb),
            title: info(title),
            submeta: info(submeta),
            submetaText: submeta?.textContent ?? null,
            titleText: title?.textContent ?? '',
            badge: info(slot.querySelector('.tv-tile-badge')),
          };
        });
        return {
          heading: info(section?.querySelector('.tv-home-heading') ?? null),
          grid: info(grid),
          slots: slots.map(info),
          tiles,
          docWidth: document.documentElement.scrollWidth,
          visibleFull: slots.filter((slot) => {
            const r = slot.getBoundingClientRect();
            return r.left >= 0 && r.right <= window.innerWidth;
          }).length,
        };
      });

      // A3: horizontal shelf with 112px 2:3 covers, ~3.5 visible, no document overflow.
      expect(library.heading?.paddingLeft).toBe(16);
      expect(library.heading?.fontSize).toBeGreaterThanOrEqual(16);
      expect(library.grid?.display).toBe('flex');
      expect(library.grid?.overflowX).toBe('auto');
      expect(library.tiles).toHaveLength(14);
      expect(library.visibleFull).toBeGreaterThanOrEqual(3);
      const fourth = library.slots[3]!;
      expect(fourth.x).toBeLessThan(target.width);
      expect(fourth.x).toBeGreaterThan(library.slots[2]!.right);
      if (target.width === 436) {
        // ~3.5 covers: three whole, the fourth visibly peeking by ~50px.
        expect(target.width - fourth.x).toBeGreaterThanOrEqual(40);
      }
      for (const tile of library.tiles.slice(0, 6)) {
        expect(tile.thumb?.w).toBeCloseTo(112, 0);
        const coverRatio = tile.thumb!.h / tile.thumb!.w;
        expect(coverRatio).toBeGreaterThan(1.45);
        expect(coverRatio).toBeLessThan(1.55);
        expect(tile.thumb?.radius).toBeCloseTo(14, 0);
        expect(tile.title?.position).toBe('absolute');
        expect(tile.title?.color).toBe('rgb(234, 240, 248)');
        expect(tile.title?.fontSize).toBe(12);
        // Title over the dark scrim at the cover's foot.
        expect(tile.title!.y).toBeGreaterThanOrEqual(tile.thumb!.y);
        expect(tile.title!.bottom).toBeLessThanOrEqual(tile.thumb!.bottom);
        expect(tile.title!.x).toBeGreaterThanOrEqual(tile.thumb!.x);
        expect(tile.title!.right).toBeLessThanOrEqual(tile.thumb!.right);
      }
      // The badge is not painted over the cover on the phone shelf (the fixture's releasing show
      // carries one in the DOM, hidden by the phone sheet).
      const withBadge = library.tiles.filter((tile) => tile.badge !== null);
      expect(withBadge.length).toBeGreaterThan(0);
      expect(withBadge.every((tile) => tile.badge?.display === 'none')).toBe(true);
      // The fixture's first entry (Ane Naru Mono) has neither score nor studio: no placeholder.
      const unrated = library.tiles.find((tile) => tile.titleText === 'Ane Naru Mono');
      expect(unrated).toBeDefined();
      // Negative: no empty span/placeholder line is mounted for the unrated entry.
      expect(unrated?.submeta).toBeNull();
      expect(unrated?.submetaText).toBeNull();
      // The second entry carries `7.7 · Sunrise` under the cover, 12px muted.
      const rated = library.tiles.find((tile) => tile.submetaText !== null);
      expect(rated?.submetaText).toMatch(/^\d\.\d · \S/);
      expect(rated?.submeta?.display).toBe('block');
      expect(rated?.submeta?.fontSize).toBe(12);
      expect(rated?.submeta?.color).toBe('rgb(159, 180, 205)');
      expect(rated!.submeta!.y).toBeGreaterThanOrEqual(rated!.thumb!.bottom);
      expect(library.docWidth).toBe(target.width);

      // DURING/AFTER: the hero arrows page the band and only one dot stays active.
      const titleBefore = await page.locator('.tv-continue-title').innerText();
      const activeDotBefore = await page.locator('.tv-continue-dot[data-active="true"]').count();
      expect(activeDotBefore).toBe(1);
      await page.locator('[data-tv-band-step="next"]').click();
      await expect
        .poll(async () => page.locator('.tv-continue-title').innerText())
        .not.toBe(titleBefore);
      expect(await page.locator('.tv-continue-dot[data-active="true"]').count()).toBe(1);
      expect(await page.locator('.tv-continue-dot').nth(1).getAttribute('data-active')).toBe(
        'true',
      );
      await page.locator('[data-tv-band-step="prev"]').click();
      await expect
        .poll(async () => page.locator('.tv-continue-title').innerText())
        .toBe(titleBefore);
      expect(await page.locator('.tv-continue-dot').nth(0).getAttribute('data-active')).toBe(
        'true',
      );
      expect(await page.locator('.tv-continue-dot[data-active="true"]').count()).toBe(1);

      // DURING/AFTER: opening the search replaces the bottom stack with one in-viewport field.
      await page.locator('[data-tv-topnav-item][data-item-id="search"]').click();
      await page.locator('[data-tv-topnav-field]').waitFor({ state: 'visible' });
      expect(await page.locator('.tv-topnav-items').count()).toBe(0);
      const fieldBox = await page.locator('[data-tv-topnav-field]').boundingBox();
      expect(fieldBox).not.toBeNull();
      expect(fieldBox!.x).toBeGreaterThanOrEqual(0);
      expect(fieldBox!.x + fieldBox!.width).toBeLessThanOrEqual(target.width + 1);
      expect(fieldBox!.y).toBeGreaterThanOrEqual(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(target.width);
      await page.locator('.tv-rail-search-back').click();
      await page.locator('.tv-topnav-items').waitFor({ state: 'visible' });
      expect(await page.locator('.tv-topnav-label').count()).toBe(3);
      const pillAfter = await page.locator('.tv-topnav-items').boundingBox();
      expect(pillAfter!.width).toBeGreaterThanOrEqual(target.width - 34);

      // AFTER (another screen): «Lançamentos» keeps the compact top bar — no fixed bottom pill.
      if (target.width === 436) {
        await page.locator('[data-tv-topnav-item][data-item-id="season"]').click();
        await page.waitForURL('**/season');
        // The URL changes before React commits the route render; wait for the bar to drop the
        // home pill class, then measure the compact top bar the other screens keep.
        await page.waitForFunction(
          () => !document.querySelector('.tv-topnav')?.classList.contains('tv-topnav--home'),
        );
        const seasonNav = await page.evaluate(() => {
          const items = document.querySelector<HTMLElement>('.tv-topnav-items');
          const label = document.querySelector<HTMLElement>('.tv-topnav-label');
          const nav = document.querySelector<HTMLElement>('.tv-topnav');
          return {
            home: nav?.classList.contains('tv-topnav--home') ?? true,
            position: items === null ? null : getComputedStyle(items).position,
            labelDisplay: label === null ? null : getComputedStyle(label).display,
            docWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
          };
        });
        expect(seasonNav.home).toBe(false);
        expect(seasonNav.position).not.toBe('fixed');
        expect(seasonNav.labelDisplay).toBe('none');
        expect(seasonNav.docWidth).toBe(seasonNav.innerWidth);
      }
    });
  }

  test('1280x800: the phone rules never leak into the 10-foot desktop shelf', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== '1280x800', 'desktop check runs once');
    test.setTimeout(120_000);
    await openPhoneShelf(page, 1280, 800);

    const desktop = await page.evaluate(() => {
      const style = (selector: string) => {
        const el = document.querySelector<HTMLElement>(selector);
        if (el === null) return null;
        const s = getComputedStyle(el);
        return {
          display: s.display,
          position: s.position,
          radius: parseFloat(s.borderRadius),
          gridColumns: s.gridTemplateColumns,
          justifyContent: s.justifyContent,
        };
      };
      const poster = document.querySelector<HTMLElement>('#tv-section-library .tv-tile-slot');
      return {
        docWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        navItems: style('.tv-topnav-items'),
        label: style('.tv-topnav-label'),
        hero: style('.tv-continue-card'),
        library: style('#tv-section-library .tv-library-grid'),
        librarySubmeta: style('#tv-section-library .tv-tile-submeta'),
        posterWidth: poster?.getBoundingClientRect().width ?? null,
        rowArrow: style('.tv-row-arrow'),
      };
    });

    expect(desktop.docWidth).toBe(desktop.innerWidth);
    // Negative: no bottom pill, no stacked labels, no 22px hero radius, no horizontal shelf.
    expect(desktop.navItems?.position).not.toBe('fixed');
    expect(desktop.navItems?.display).toBe('flex');
    expect(desktop.label?.display).not.toBe('none');
    expect(desktop.hero?.radius).toBeCloseTo(14, 0);
    expect(desktop.library?.display).toBe('grid');
    expect(desktop.library?.gridColumns).toContain('180px');
    expect(desktop.posterWidth).toBeCloseTo(180, 0);
    expect(desktop.librarySubmeta?.display).toBe('none');
    expect(desktop.rowArrow?.display).not.toBe('none');
  });
});
