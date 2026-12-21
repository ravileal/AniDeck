import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page, Route } from '@playwright/test';
import { stubApi } from './api-stub';

/**
 * `/logs` — geometry and behaviour in real Chromium (spec 56).
 *
 * Not a versioned baseline on purpose: the screen is measured by invariants (no horizontal
 * overflow, every landmark visible, monospaced list ≥ 12 px, auto-scroll really scrolls) and the
 * three states are screenshotted into `docs/evidence/` for the review.
 */

const EVIDENCE = path.join(__dirname, '../../docs/evidence');
const FIXTURE = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, '../../apps/web/src/tv/logs/__fixtures__/logs-page.json'),
    'utf8',
  ),
) as {
  logs: Record<string, unknown>[];
  modules: string[];
};

const generatedPage = (): Record<string, unknown> => ({
  logs: Array.from({ length: 120 }, (_, index) => {
    const base = FIXTURE.logs[index % FIXTURE.logs.length]!;
    return {
      ...base,
      id: 1001 + index,
      ts: `2026-12-18T17:${String(12 + Math.floor(index / 60)).padStart(2, '0')}:${String(
        index % 60,
      ).padStart(2, '0')}.000Z`,
      message: `${String(base['message'])} #${String(index + 1)}`,
    };
  }),
  next_cursor: '1120',
  total: 1842,
  order: 'asc',
  modules: FIXTURE.modules,
});

const fakeEventSourceScript = (withLiveLog: boolean): string => `
(() => {
  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.closed = false;
      this.listeners = new Map();
      window.__fakeEventSources = window.__fakeEventSources || [];
      window.__fakeEventSources.push(this);
      window.setTimeout(() => this.emit('ready', { cursor: 1120 }), 0);
      if (${withLiveLog ? 'true' : 'false'}) {
        window.setTimeout(() => this.emit('log', {
          id: 2000, ts: '2026-12-18T17:30:00.000Z', module: 'system', level: 'info',
          message: 'log ao vivo de teste visual', attrs: {}
        }), 40);
      }
    }
    addEventListener(name, listener) {
      const list = this.listeners.get(name) || [];
      list.push(listener);
      this.listeners.set(name, list);
    }
    emit(name, data) {
      const event = data === undefined
        ? new Event(name)
        : new MessageEvent(name, { data: typeof data === 'string' ? data : JSON.stringify(data) });
      for (const listener of this.listeners.get(name) || []) listener(event);
    }
    close() { this.closed = true; }
  }
  window.EventSource = FakeEventSource;
})();
`;

type Mode = 'live' | 'empty' | 'error';

async function installLogsOverrides(page: Page, mode: Mode): Promise<void> {
  await page.addInitScript(fakeEventSourceScript(mode === 'live'));
  await stubApi(page);
  await page.route('**/api/v1/logs**', (route: Route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/v1/logs') {
      if (mode === 'error') {
        return route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'logs_unavailable', message: 'Logs are not configured' }),
        });
      }
      if (mode === 'empty') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            logs: [],
            next_cursor: null,
            total: 0,
            order: 'asc',
            modules: [],
          }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(generatedPage()),
      });
    }
    if (pathname === '/api/v1/logs/status' && mode === 'error') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ live: false, uptime_s: null, version: null, checked_at: '' }),
      });
    }
    return route.fallback();
  });
}

async function openLogs(page: Page, mode: Mode): Promise<void> {
  await installLogsOverrides(page, mode);
  await page.goto('/logs');
  await page.locator('.tv-logs h1').waitFor({ state: 'visible' });
  if (mode === 'live') {
    await page.getByText(/Em tempo real • Ativo/).waitFor({ state: 'visible' });
    await page.getByText(/log ao vivo de teste visual/).waitFor({ state: 'visible' });
  }
  if (mode === 'empty')
    await page.getByText('Nenhum log encontrado.').waitFor({ state: 'visible' });
  if (mode === 'error') {
    await page.getByRole('button', { name: 'Tentar novamente' }).waitFor();
    await page
      .getByText('Logs indisponíveis: o token de acesso aos logs não está configurado na API.')
      .waitFor({ state: 'visible' });
    expect(await page.getByText(/Logs are not configured/).count()).toBe(0);
  }
  await page.waitForFunction(() => document.querySelector('[data-tv-splash]') === null);
}

const measureLogs = (page: Page) =>
  page.evaluate(() => {
    const visible = (selector: string): boolean => {
      const el = document.querySelector(selector);
      if (el === null) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const list = document.querySelector('.tv-logs-list');
    const line = document.querySelector('.tv-logs-line-text');
    const sidebar = document.querySelector('.tv-logs-sidebar');
    const main = document.querySelector('.tv-logs-main');
    const shell = document.querySelector('.tv-shell--logs');
    const style = list === null ? null : getComputedStyle(list);
    const lineStyle = line === null ? null : getComputedStyle(line);
    const sidebarStyle = sidebar === null ? null : getComputedStyle(sidebar);
    const mainStyle = main === null ? null : getComputedStyle(main);
    const shellStyle = shell === null ? null : getComputedStyle(shell);
    const alphaOf = (value: string): number => {
      const slash = /\/\s*([0-9.]+)(%?)/.exec(value);
      if (slash !== null) {
        const n = Number(slash[1]);
        return slash[2] === '%' ? n / 100 : n;
      }
      const rgb = /^rgba?\(([^)]+)\)$/.exec(value);
      if (rgb !== null) {
        const parts = rgb[1]!.split(/[\s,/]+/).filter((part) => part !== '');
        if (parts.length === 4) return Number(parts[3]);
      }
      return 1;
    };
    const current = [...document.querySelectorAll('[data-tv-topnav-item]')].filter(
      (el) => el.getAttribute('data-current') === 'true',
    );
    return {
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      landmarks: {
        sidebar: visible('.tv-logs-sidebar'),
        header: visible('.tv-logs-header'),
        filters: visible('.tv-logs-filters'),
        list: visible('.tv-logs-list'),
        footer: visible('.tv-logs-footer'),
      },
      listFontFamily: style?.fontFamily ?? '',
      listFontSize: style === null ? 0 : Number.parseFloat(style.fontSize),
      lineFontSize: lineStyle === null ? 0 : Number.parseFloat(lineStyle.fontSize),
      navCurrent: current.length,
      listScrollable: list === null ? null : list.scrollHeight > list.clientHeight,
      shellBackdrop: shellStyle?.backgroundImage ?? '',
      sidebarBlur: sidebarStyle?.backdropFilter ?? '',
      mainBlur: mainStyle?.backdropFilter ?? '',
      sidebarAlpha: alphaOf(sidebarStyle?.backgroundColor ?? ''),
      mainAlpha: alphaOf(mainStyle?.backgroundColor ?? ''),
      navControls: {
        back: document.querySelector('button[aria-label="Voltar"]') !== null,
        gear: document.querySelector('button[aria-label="Configurações"]') !== null,
      },
    };
  });

test.describe('logs screen geometry', () => {
  test('holds the settings layout at 1280/1440/1920/3840 without horizontal overflow', async ({
    page,
  }, testInfo) => {
    await openLogs(page, 'live');
    const backdrop = await page.request.get('/brand/logs-backdrop.svg');
    expect(backdrop.status()).toBe(200);
    expect(await backdrop.text()).toContain('<svg');
    await page.waitForTimeout(150);
    const measured = await measureLogs(page);
    expect(measured.overflowX).toBeLessThanOrEqual(0);
    expect(measured.landmarks).toEqual({
      sidebar: true,
      header: true,
      filters: true,
      list: true,
      footer: true,
    });
    expect(measured.listFontFamily.toLowerCase()).toContain('mono');
    expect(measured.listFontSize).toBeGreaterThanOrEqual(12);
    expect(measured.lineFontSize).toBeGreaterThanOrEqual(12);
    expect(measured.navCurrent).toBe(0);
    expect(measured.listScrollable).toBe(true);
    expect(measured.shellBackdrop).toContain('logs-backdrop.svg');
    expect(measured.sidebarBlur).toContain('blur(');
    expect(measured.mainBlur).toContain('blur(');
    expect(measured.sidebarAlpha).toBeGreaterThanOrEqual(0.4);
    expect(measured.sidebarAlpha).toBeLessThanOrEqual(0.58);
    expect(measured.mainAlpha).toBeGreaterThanOrEqual(0.4);
    expect(measured.mainAlpha).toBeLessThanOrEqual(0.58);
    expect(measured.navControls).toEqual({ back: true, gear: true });

    if (testInfo.project.name !== '3840x2160') {
      fs.mkdirSync(EVIDENCE, { recursive: true });
      await page.screenshot({
        path: path.join(EVIDENCE, `logs-live-${testInfo.project.name}.png`),
      });
    }
  });

  test('auto-scroll follows new logs when checked and pauses when unchecked', async ({ page }) => {
    await openLogs(page, 'live');
    const list = page.locator('.tv-logs-list');
    await expect(page.locator('.tv-logs-line')).toHaveCount(121);

    const atBottom = await list.evaluate(
      (el) =>
        el.scrollHeight > el.clientHeight && el.scrollTop + el.clientHeight >= el.scrollHeight - 2,
    );
    expect(atBottom).toBe(true);

    await page.getByLabel('Auto-scroll').uncheck();
    await expect(page.getByText(/Auto-scroll pausado/)).toBeVisible();
    const pausedTop = await list.evaluate((el) => {
      el.scrollTop = 0;
      return el.scrollTop;
    });
    expect(pausedTop).toBe(0);

    await page.evaluate(() => {
      const source = (
        window as unknown as {
          __fakeEventSources?: Array<{ emit: (n: string, d: unknown) => void }>;
        }
      ).__fakeEventSources?.[0];
      source?.emit('log', {
        id: 3000,
        ts: '2026-12-18T17:40:00.000Z',
        module: 'system',
        level: 'warn',
        message: 'linha com auto-scroll pausado',
        attrs: {},
      });
    });
    await expect(page.getByText(/linha com auto-scroll pausado/)).toBeVisible();
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(0);
    await expect(
      list.evaluate((el) => el.scrollTop + el.clientHeight < el.scrollHeight),
    ).resolves.toBe(true);

    await page.getByLabel('Auto-scroll').check();
    await expect(page.getByText(/Auto-scroll ativo/)).toBeVisible();
    await expect
      .poll(() => list.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 2))
      .toBe(true);
  });

  test('screenshots live, empty and error states at the TV ruler (1920x1080)', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== '1920x1080', 'evidence screenshots are taken at 1080p');
    fs.mkdirSync(EVIDENCE, { recursive: true });
    for (const mode of ['live', 'empty', 'error'] as const) {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await openLogs(page, mode);
      await page.waitForTimeout(120);
      await page.screenshot({ path: path.join(EVIDENCE, `logs-${mode}-1920x1080.png`) });
      await page.goto('about:blank');
    }
  });
});
