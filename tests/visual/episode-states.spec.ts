import { expect, test } from '@playwright/test';
import type { Page, Route } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The episode row's four states, measured in Chromium (T85).
 *
 * The Vitest suites prove the markup; they cannot prove what the browser *paints* — jsdom has no
 * layout, so `getClientRects()` there answers nothing and a `display: none` span is indistinguishable
 * from a visible one. This spec is the other half:
 *
 * 1. the download's share is the **download button's border**, and the only text inside that button
 *    is the `43%`;
 * 2. while the player prepares, the **play button's border turns** and the button prints no text at
 *    all;
 * 3. a delete opens a toast that **carries no control** (no `Desfazer`), and the row is the only
 *    place a new download can be asked for;
 * 4. a failed row swaps the play for the **info** and the download for the **try-again**, and the
 *    info modal prints the api's own reason.
 *
 * Everything is measured with `getClientRects()` / `getBoundingClientRect()`: a node with no box is
 * not on screen, whatever `getByText` believes.
 */

const FIXTURES = path.join(__dirname, 'fixtures');
const detail = JSON.parse(
  fs.readFileSync(path.join(FIXTURES, 'series-detail.json'), 'utf8'),
) as Record<string, unknown> & { episodes: Record<string, unknown>[]; season: number };

const SEASON = detail.season;

/** One episode row, in the shape the api serves. */
function row(number: number, overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 900 + number,
    seriesId: detail.id,
    season: SEASON,
    number,
    title: null,
    airDate: '2026-10-02T16:23:00.000Z',
    monitored: true,
    hasFile: false,
    watched: false,
    file: null,
    status: 'ready',
    aired: true,
    download: null,
    pack: null,
    synthetic: false,
    progress: null,
    thumbUrl: null,
    playback: { state: 'no_file', reason: null },
    ...overrides,
  };
}

const playable = {
  enabled: true,
  mode: 'file',
  reason: null,
  hash: null,
  file_index: null,
  file_ref: null,
  title: 'Episódio',
  hls_url: '/player/hls/local/ref/master.m3u8',
  playerUrl: 'http://localhost:8498/hls/local/ref/master.m3u8',
  playerBaseUrl: 'http://localhost:8498',
  playerToken: 't',
  subtitle: { state: 'none', source: 'none', translated: false, track: null },
};

const EPISODES: Record<string, unknown>[] = [
  row(1, {
    hasFile: true,
    status: 'imported',
    playback: { state: 'ready', reason: null },
    file: {
      id: 1,
      episodeId: 901,
      path: '/animes/x/E01.mkv',
      size: 1,
      quality: null,
      releaseGroup: null,
      importedAt: '2026-12-01T00:00:00.000Z',
    },
  }),
  row(2, {
    status: 'downloading',
    download: {
      queueItemId: 'q-2',
      state: 'downloading',
      infoHash: 'abc',
      phase: 'downloading',
      prepareError: null,
      lastError: null,
    },
  }),
  row(3, {
    status: 'downloading',
    download: {
      queueItemId: 'q-3',
      state: 'queued',
      infoHash: null,
      phase: 'preparing',
      prepareError: null,
      lastError: null,
    },
  }),
  row(4, {
    status: 'failed',
    download: {
      queueItemId: 'q-4',
      state: 'failed',
      infoHash: null,
      phase: 'failed',
      prepareError: null,
      lastError: 'no_healthy_peers',
    },
  }),
  row(5, {
    hasFile: true,
    status: 'failed',
    file: {
      id: 5,
      episodeId: 905,
      path: '/animes/x/E05.mkv',
      size: 1,
      quality: null,
      releaseGroup: null,
      importedAt: '2026-12-01T00:00:00.000Z',
    },
    playback: { state: 'player_unavailable', reason: 'player_refused' },
  }),
];

const json = (route: Route, body: unknown): Promise<void> =>
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

/** The queue stream: one frame with the row of E02 and its torrent sample, then a long retry. */
const STREAM =
  'retry: 60000\n\n' +
  'event: ready\ndata: {}\n\n' +
  'event: hub\ndata: {"state":"live"}\n\n' +
  `event: queue\ndata: ${JSON.stringify({
    revision: 1,
    generatedAt: '2026-12-04T15:00:00.000Z',
    count: 1,
    items: [
      {
        id: 'q-2',
        series: { id: detail.id, title: 'Tokyo' },
        releaseId: null,
        season: SEASON,
        episodes: [2],
        state: 'downloading',
        attempts: 0,
        lastError: null,
        createdAt: '2026-12-04T14:00:00.000Z',
        updatedAt: '2026-12-04T14:00:00.000Z',
        source: {
          indexer: 'nyaa',
          title: 'x S04E02',
          pageUrl: null,
          infoHash: 'abc',
          size: 1,
          category: null,
        },
        timeline: [],
        files: [],
        translation: null,
      },
    ],
  })}\n\n` +
  `event: progress\ndata: ${JSON.stringify({
    topic: 'download.progress',
    seq: 1,
    receivedAt: '2026-12-04T15:00:00.000Z',
    payload: {
      source: 'hub',
      sampledAt: '2026-12-04T15:00:00.000Z',
      count: 1,
      torrents: [
        {
          infoHash: 'abc',
          name: 'x S04E02',
          percent: 42.6,
          rateDownload: 2_000_000,
          rateUpload: 0,
          etaSeconds: 30,
          status: 4,
          leftBytes: 800,
          totalBytes: 1400,
          downloadedBytes: 600,
          downloadDir: '/downloads',
          error: 0,
          errorString: '',
        },
      ],
    },
  })}\n\n`;

/** Stubs the api for this screen: the detail, the playback, the stream and the writes. */
async function stub(page: Page): Promise<{ retried: () => number }> {
  let deleted = false;
  let retries = 0;
  const current = (): Record<string, unknown> => ({
    ...detail,
    season: SEASON,
    episodes: EPISODES.map((episode) =>
      deleted && episode.number === 1
        ? { ...episode, hasFile: false, file: null, status: 'ready', download: null }
        : episode,
    ),
  });

  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    return url.hostname === 'localhost' ? route.continue() : route.abort();
  });

  await page.route('**/api/v1/**', (route) => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    if (pathname === '/api/v1/queue/stream') {
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        headers: { 'cache-control': 'no-cache' },
        body: STREAM,
      });
    }
    if (pathname === `/api/v1/series/${String(detail.id)}`) return json(route, current());
    if (pathname === '/api/v1/series') return json(route, []);
    if (pathname === '/api/v1/queue') return json(route, []);
    if (pathname === '/api/v1/queue/swaps') return json(route, []);
    if (pathname === '/api/v1/queue/files') return json(route, []);
    if (/\/file$/.test(pathname) && method === 'DELETE') {
      deleted = true;
      return route.fulfill({ status: 204, body: '' });
    }
    // The row's own `Tentar novamente`: counted, because a dialog must never be the one asking.
    if (/\/retry$/.test(pathname) && method === 'POST') {
      retries += 1;
      return route.fulfill({ status: 204, body: '' });
    }
    const playback = /^\/api\/v1\/episodes\/(\d+)\/playback$/.exec(pathname);
    if (playback !== null) {
      const id = Number(playback[1]);
      if (deleted && id === 901) return json(route, { ...playable, enabled: false, mode: 'none' });
      return json(
        route,
        id === 905
          ? { ...playable, enabled: false, mode: 'none', reason: 'player_refused' }
          : playable,
      );
    }
    return json(route, { items: [] });
  });

  await page.route('**/config', (route) =>
    json(route, {
      libraryPath: '/animes',
      downloadsPath: '/downloads',
      hubUrl: 'http://127.0.0.1:8787',
      importMode: 'hardlink',
      version: 'visual',
      indexers: ['animetosho'],
    }),
  );

  return { retried: () => retries };
}

/** Every text node with a box, inside `selector`: the honest version of "what the user reads". */
async function visibleText(page: Page, selector: string): Promise<string[]> {
  return page.evaluate((target) => {
    const root = document.querySelector(target);
    if (root === null) return [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const texts: string[] = [];
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = (node.textContent ?? '').trim();
      if (text === '') continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      if (range.getClientRects().length === 0) continue;
      texts.push(text);
    }
    return texts;
  }, selector);
}

test.describe('episode row states (T85)', () => {
  test('the download share is the download button border, and its only legend is the %', async ({
    page,
  }) => {
    await stub(page);
    await page.goto(`/series/${String(detail.id)}`);
    const button = page.locator('.episode-download[data-download-progress]');
    await expect(button).toBeVisible();

    // 1. The number is on the control, and the control is a real box.
    const paint = await button.evaluate((node) => ({
      ...(() => {
        const pct = node.querySelector('.episode-download-pct') as HTMLElement | null;
        return {
          button: node.getBoundingClientRect().toJSON() as DOMRect,
          pct: pct?.getBoundingClientRect().toJSON() ?? null,
          style: getComputedStyle(node).backgroundImage,
          pctPosition: pct === null ? null : getComputedStyle(pct).position,
        };
      })(),
    }));
    expect(paint.button.width).toBeGreaterThan(24);
    expect(paint.style).toContain('conic-gradient');
    await expect(button).toHaveAttribute('data-download-progress', '43');

    // 2. The legend: the percent, with a box, **inside** the control's own rect — a legend on the
    //    button, not a caption beside it.
    const texts = await visibleText(page, '.episode-download[data-download-progress]');
    expect(texts.join('')).toBe('43%');
    expect(paint.pctPosition).toBe('absolute');
    expect(paint.pct?.left ?? 0).toBeGreaterThanOrEqual(paint.button.left);
    expect(paint.pct?.right ?? 0).toBeLessThanOrEqual(paint.button.right);
    expect((paint.pct?.width ?? 0) * (paint.pct?.height ?? 0)).toBeGreaterThan(0);

    // 3. No word anywhere near it claims the download.
    const row = page.locator('tbody tr').nth(1);
    expect(await row.innerText()).not.toContain('Baixando');
    expect(await row.innerText()).not.toContain('faltam');
  });

  test('while the player prepares, the play border turns and the button has no text', async ({
    page,
  }) => {
    await stub(page);
    await page.goto(`/series/${String(detail.id)}`);
    const wrapper = page.locator('.episode-preparing');
    await expect(wrapper.first()).toBeVisible();

    // The border that turns is the wrapper's own ring, painted from CSS.
    const ring = await wrapper.first().evaluate((node) => {
      const style = getComputedStyle(node, '::before');
      return { name: style.animationName, iterations: style.animationIterationCount };
    });
    expect(ring.name).toBe('episode-preparing-spin');
    expect(ring.iterations).toBe('infinite');

    // Geometry: the ring wraps the control (it is the button's border, not a sibling mark).
    const ringBox = await wrapper.first().boundingBox();
    const inner = await wrapper.first().locator('button').boundingBox();
    expect(ringBox?.width).toBeGreaterThanOrEqual(inner?.width ?? 0);
    expect(ringBox?.height).toBeGreaterThanOrEqual(inner?.height ?? 0);

    // No legend at all: not "Assistir", not "Preparando…".
    const texts = await visibleText(page, '.episode-preparing');
    expect(texts).toEqual([]);
    expect(await wrapper.first().innerText()).toBe('');
    await expect(wrapper.first().locator('button')).toHaveAttribute('aria-label', 'Assistir E03');
  });

  test('deleting opens a toast with no control — the row is the only way back', async ({
    page,
  }) => {
    await stub(page);
    await page.goto(`/series/${String(detail.id)}`);
    const trash = page.locator('button[aria-label^="Excluir o arquivo de E01"]');
    await expect(trash).toBeVisible();

    // The legend of the confirmation is gone: the armed control says the same thing it always did.
    await trash.click();
    const armed = page.locator('button[aria-label^="Confirmar a exclusão"]');
    await expect(armed).toBeVisible();
    expect(await armed.getAttribute('title')).toBe(
      'Excluir o arquivo de E01 de Tokyo Revengers: Santen Sensou-hen',
    );

    await armed.click();
    const toast = page.locator('[data-removal-toast]');
    await expect(toast).toBeVisible();
    expect(await toast.innerText()).toContain('Arquivo excluído do disco');

    // The whole point of T85: nothing inside it is pressable, and there is no countdown.
    expect(await toast.locator('button').count()).toBe(0);
    expect(await page.locator('button', { hasText: 'Desfazer' }).count()).toBe(0);
    expect(await page.locator('.undo-toast-timer').count()).toBe(0);

    // Card order §1: the row is already in its final shape while the notice is up — ready to
    // download, with the download verb, and not one removal mark left on the page.
    const row = page.locator('tbody tr').first();
    await expect(row).toContainText('Pronto para baixar');
    await expect(row.locator('button[aria-label="Baixar E01"]')).toBeVisible();
    expect(await page.locator('tbody [data-removal="true"]').count()).toBe(0);
    expect(await page.locator('tbody [data-removal="false"]').count()).toBe(0);
    expect(await page.locator('tbody [data-removing="true"]').count()).toBe(0);
    expect(await page.locator('tbody [data-removing="false"]').count()).toBe(0);
    const rowText = (await visibleText(page, 'tbody tr:first-child')).join(' ').toLowerCase();
    expect(rowText).toContain('pronto para baixar');
    expect(rowText).not.toContain('removido');
    expect(rowText).not.toMatch(/desfazer|restaurar/);
  });

  test('a failed episode swaps play for info, and the modal only explains', async ({ page }) => {
    const api = await stub(page);
    await page.goto(`/series/${String(detail.id)}`);

    const failedRow = page.locator('tbody tr').nth(3);
    await expect(failedRow.locator('button[aria-label="Tentar novamente E04"]')).toBeVisible();
    await expect(failedRow.locator('button[aria-label="Assistir E04"]')).toHaveCount(0);

    await failedRow.locator('[data-failure-info="true"]').click();
    const modal = page.locator('[data-failure-modal]');
    await expect(modal).toBeVisible();
    // The api's reason, in words — and the code only as an attribute, never as the sentence.
    expect(await modal.getAttribute('data-failure-code')).toBe('no_healthy_peers');
    expect(await modal.locator('[data-failure-reason]').innerText()).toBe(
      'Nenhum par saudável apareceu para este torrent: o download ficou parado e foi encerrado.',
    );

    // Card order §3: the dialog explains and only closes. Its two controls are the `✕` and
    // `Fechar`, the focus is on the close, and no second attempt lives inside it.
    expect(await modal.getByRole('button', { name: 'Tentar novamente' }).count()).toBe(0);
    // The dialog's two controls are the header `✕` and `Fechar`; the content holds only the close.
    expect(await page.locator('[role="dialog"] button').count()).toBe(2);
    expect(await modal.locator('button').count()).toBe(1);
    expect(await page.evaluate(() => document.activeElement?.textContent?.trim() ?? '')).toBe(
      'Fechar',
    );

    await modal.getByRole('button', { name: 'Fechar' }).click();
    await expect(modal).toHaveCount(0);

    // The attempt that can change the outcome is the row's, and it reaches the api.
    await failedRow.locator('button[aria-label="Tentar novamente E04"]').click();
    await expect.poll(() => api.retried()).toBe(1);
  });
});
