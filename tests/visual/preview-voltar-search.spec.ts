import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { stubApi } from './api-stub';

/**
 * S66 (operator): the preview's back is a pill at the top-left of the screen, and the search
 * field is a translucent capsule with a neutral border — the back arrow stands outside it as
 * its own pill. jsdom cannot resolve any of this, so the computed styles are measured in
 * Chromium over the real shipped CSS, and the live route is screenshotted for the operator's
 * approval before the commit that carries the change.
 */
const THEME_CSS = fs.readFileSync(path.join(__dirname, '../../apps/web/src/theme.css'), 'utf8');
const TV_CSS = fs.readFileSync(path.join(__dirname, '../../apps/web/src/tv/tv.css'), 'utf8');
const NAV_CSS = fs.readFileSync(path.join(__dirname, '../../apps/web/src/tv/tvNav.css'), 'utf8');

async function mount(page: Page, body: string): Promise<void> {
  await page.setContent(
    `<!doctype html><html><head><style>${THEME_CSS}</style><style>${TV_CSS}</style><style>${NAV_CSS}</style></head><body>${body}</body></html>`,
  );
}

test('the preview back pill is absolute at the top-left of the preview area', async ({ page }) => {
  await mount(
    page,
    '<section class="tv-preview"><button type="button" class="tv-preview-voltar-pill">← Voltar</button></section>',
  );

  const box = await page.evaluate(() => {
    const el = document.querySelector('.tv-preview-voltar-pill')!;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return { position: style.position, left: style.left, top: style.top, rectLeft: rect.left };
  });
  expect(box.position).toBe('absolute');
  expect(box.left).toBe('72px');
  expect(box.top).toBe('36px');
});

test('the search field has no gradient border; its back arrow is a filled pill', async ({
  page,
}) => {
  await mount(
    page,
    '<nav class="tv-topnav"><div class="tv-topnav-field"><div class="tv-rail-search">' +
      '<button type="button" class="tv-rail-search-back" aria-label="Voltar ao menu">←</button>' +
      '<div class="tv-rail-search-main"><div class="tv-rail-search-field">' +
      '<input class="tv-rail-search-input" placeholder="Buscar animes, episódios, personagens..." />' +
      '</div></div></div></div></nav>',
  );

  const field = await page.evaluate(() => {
    const style = getComputedStyle(document.querySelector('.tv-rail-search-field')!);
    return { backgroundImage: style.backgroundImage, borderTopColor: style.borderTopColor };
  });
  expect(field.backgroundImage).toBe('none');
  expect(field.borderTopColor).toBe('rgba(255, 255, 255, 0.16)');

  const back = await page.evaluate(() => {
    const style = getComputedStyle(document.querySelector('.tv-rail-search-back')!);
    return {
      backgroundColor: style.backgroundColor,
      borderTopWidth: style.borderTopWidth,
      borderRadius: style.borderTopLeftRadius,
    };
  });
  expect(back.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
  expect(back.borderTopWidth).toBe('1px');
  expect(back.borderRadius).toBe('999px');
});

async function waitSplashGone(page: Page): Promise<void> {
  await page.waitForFunction(() => document.querySelector('[data-tv-splash]') === null, null, {
    timeout: 15_000,
  });
}

test('live preview route: back pill sits top-left (screenshot for operator approval)', async ({
  page,
}) => {
  await stubApi(page);
  await page.goto('/tv/anilist/16498');
  await page.waitForSelector('[data-tv-preview-title]', { timeout: 15_000 });
  await waitSplashGone(page);
  await page.waitForTimeout(800);

  const rect = await page.locator('.tv-preview-voltar-pill').boundingBox();
  expect(rect).not.toBeNull();
  expect(rect!.x).toBeLessThan(120);
  expect(rect!.y).toBeLessThan(220);
  await page.screenshot({ path: '/tmp/opencode/s66-preview-tv.png' });
});

test('live shelf route: open search screenshots (field + arrow, no gradient border)', async ({
  page,
}) => {
  await stubApi(page);
  await page.goto('/tv');
  await page.waitForSelector('[data-tv-topnav]', { timeout: 15_000 });
  await waitSplashGone(page);
  await page.getByRole('button', { name: 'Buscar' }).click();
  await page.waitForSelector('.tv-rail-search-input', { timeout: 10_000 });
  const field = await page.evaluate(() => {
    const style = getComputedStyle(document.querySelector('.tv-rail-search-field')!);
    return { backgroundImage: style.backgroundImage, borderTopColor: style.borderTopColor };
  });
  expect(field.backgroundImage).toBe('none');
  expect(field.borderTopColor).toBe('rgba(255, 255, 255, 0.16)');
  await page.screenshot({ path: '/tmp/opencode/s66-search-tv.png' });
});

test('mobile screenshots: preview pill and search field at 390px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stubApi(page);
  await page.goto('/tv/anilist/16498');
  await page.waitForSelector('[data-tv-preview-title]', { timeout: 15_000 });
  await waitSplashGone(page);
  await page.waitForTimeout(800);
  await page.screenshot({ path: '/tmp/opencode/s66-preview-mobile.png' });

  await page.goto('/tv');
  await page.waitForSelector('[data-tv-topnav]', { timeout: 15_000 });
  await waitSplashGone(page);
  await page.getByRole('button', { name: 'Buscar' }).click();
  await page.waitForSelector('.tv-rail-search-input', { timeout: 10_000 });
  await page.screenshot({ path: '/tmp/opencode/s66-search-mobile.png' });
});
