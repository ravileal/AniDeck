import { expect, test } from '@playwright/test';
import type { Page, Route } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Spec 58 — playback readiness in a real Chromium.
 *
 * Measured against the stubbed api (no real request leaves the browser):
 * - `ready` + `enabled:true` (E01) paints `baixado` success, seal/`pronto para assistir` and play;
 * - `unverified` + `/playback` 502 (E02), `player_unavailable` + `/playback` 503 (E03),
 *   `ready` + `/playback` 502 (E04) and `unverified` + playable answer (E05) are all non-success:
 *   neutral/alert, no play, no baixado/pronto seal, delete remains;
 * - retry transitions failure -> verifying (in-flight) -> ready+enabled (`baixado`/play) and
 *   invalidates the cached verdict.
 *
 * Screenshots land in `docs/evidence/episode-readiness-*-1920x1080.png` at the TV ruler.
 */

const EVIDENCE = path.join(__dirname, '../../docs/evidence');
const FIXTURES = path.join(__dirname, 'fixtures');
const detail = JSON.parse(
  fs.readFileSync(path.join(FIXTURES, 'series-detail.json'), 'utf8'),
) as Record<string, unknown> & { episodes: Record<string, unknown>[]; season: number };
const SEASON = detail.season;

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

const fileOf = (number: number): Record<string, unknown> => ({
  id: number,
  episodeId: 900 + number,
  path: `/animes/x/E0${String(number)}.mkv`,
  size: 1,
  quality: null,
  releaseGroup: null,
  importedAt: '2026-12-01T00:00:00.000Z',
});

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

const disabled = (reason: string): Record<string, unknown> => ({
  ...playable,
  enabled: false,
  mode: 'none',
  hls_url: null,
  reason,
});

const json = (route: Route, body: unknown, status = 200): Promise<void> =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const STREAM = 'retry: 60000\n\nevent: ready\ndata: {}\n\nevent: hub\ndata: {"state":"live"}\n\n';

const EPISODES: Record<string, unknown>[] = [
  row(1, {
    hasFile: true,
    status: 'imported',
    playback: { state: 'ready', reason: null },
    file: fileOf(1),
  }),
  row(2, {
    hasFile: true,
    status: 'failed',
    playback: { state: 'unverified', reason: null },
    file: fileOf(2),
  }),
  row(3, {
    hasFile: true,
    status: 'failed',
    playback: { state: 'player_unavailable', reason: 'player_unreachable' },
    file: fileOf(3),
  }),
  row(4, {
    hasFile: true,
    status: 'imported',
    playback: { state: 'ready', reason: null },
    file: fileOf(4),
  }),
  row(5, {
    hasFile: true,
    status: 'failed',
    playback: { state: 'unverified', reason: null },
    file: fileOf(5),
  }),
];

async function stubStates(page: Page): Promise<void> {
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    return url.hostname === 'localhost' ? route.continue() : route.abort();
  });
  await page.route('**/api/v1/**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/v1/queue/stream') {
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        headers: { 'cache-control': 'no-cache' },
        body: STREAM,
      });
    }
    if (pathname === `/api/v1/series/${String(detail.id)}`) {
      return json(route, { ...detail, season: SEASON, episodes: EPISODES });
    }
    if (pathname === '/api/v1/series') return json(route, []);
    if (pathname === '/api/v1/queue') return json(route, []);
    if (pathname === '/api/v1/queue/swaps') return json(route, []);
    if (pathname === '/api/v1/queue/files') return json(route, []);
    const playback = /^\/api\/v1\/episodes\/(\d+)\/playback$/.exec(pathname);
    if (playback !== null) {
      const id = Number(playback[1]);
      if (id === 901) return json(route, playable);
      if (id === 902) return json(route, { error: 'player_unreachable' }, 502);
      if (id === 903) return json(route, { error: 'player_disabled' }, 503);
      if (id === 904) return json(route, { error: 'player_unreachable' }, 502);
      if (id === 905) return json(route, playable);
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
}

const card = (page: Page, id: string) => page.locator(`[data-card-id="${id}"]`);

/** Evidence screenshot: settle fonts/paint and freeze CSS motion so bytes are deterministic. */
async function capture(page: Page, file: string): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  });
  await page.screenshot({
    path: path.join(EVIDENCE, file),
    fullPage: true,
    animations: 'disabled',
  });
}

test.describe('spec 58 — playback readiness states', () => {
  test('only ready + enabled:true paints success/play; unverified/player_unavailable/502 are neutral/alerts', async ({
    page,
  }) => {
    await stubStates(page);
    await page.goto(`/series/${String(detail.id)}`);

    // E01 — ready + enabled:true: baixado/success, pronto no selo, play habilitado, delete presente.
    const ready = card(page, '4:1');
    await expect(ready).toHaveAttribute('data-episode-state', 'downloaded');
    await expect(ready).toHaveAttribute('data-playable', 'true');
    await expect(ready.locator('[data-status-tag]')).toHaveAttribute('data-status-tag', 'baixado');
    await expect(ready.locator('[data-status-tag]')).toHaveAttribute('data-tone', 'success');
    await expect(ready).toHaveAttribute('aria-label', /pronto para assistir/);
    await expect(ready.locator('[data-delete-id="4:1"]')).toBeVisible();

    // E02 — unverified + /playback 502: neutral, no play/baixado/pronto, delete remains.
    const unverified = card(page, '4:2');
    await expect(unverified).toHaveAttribute('data-episode-state', 'unanswered');
    await expect(unverified).toHaveAttribute('data-playable', 'false');
    await expect(unverified.locator('[data-status-tag]')).toHaveAttribute(
      'data-status-tag',
      'não verificado',
    );
    await expect(unverified.locator('[data-status-tag]')).toHaveAttribute('data-tone', 'neutral');
    await expect(unverified).not.toHaveAttribute('aria-label', /baixado|pronto para assistir/);
    await expect(unverified.locator('[data-delete-id="4:2"]')).toBeVisible();

    // E03 — player_unavailable + /playback 503: alert in words, no success/play, delete remains.
    const unavailable = card(page, '4:3');
    await expect(unavailable).toHaveAttribute('data-episode-state', 'failed');
    await expect(unavailable).toHaveAttribute('data-playable', 'false');
    await expect(unavailable.locator('[data-status-tag]')).toHaveAttribute(
      'data-status-tag',
      'player indisponível',
    );
    await expect(unavailable.locator('[data-status-tag]')).toHaveAttribute('data-tone', 'danger');
    await expect(unavailable).toHaveAttribute('aria-label', /player não respondeu/i);
    await expect(unavailable).not.toHaveAttribute('aria-label', /baixado|pronto para assistir/);
    await expect(unavailable.locator('[data-delete-id="4:3"]')).toBeVisible();

    // E04 — ready + /playback 502: an HTTP failure is never success.
    const failedRead = card(page, '4:4');
    await expect(failedRead).toHaveAttribute('data-episode-state', 'unanswered');
    await expect(failedRead).toHaveAttribute('data-playable', 'false');
    await expect(failedRead.locator('[data-status-tag]')).toHaveAttribute(
      'data-status-tag',
      'não verificado',
    );
    await expect(failedRead).not.toHaveAttribute('aria-label', /baixado|pronto para assistir/);
    await expect(failedRead.locator('[data-delete-id="4:4"]')).toBeVisible();

    // E05 — unverified + playable answer: the persisted DTO verdict blocks the upgrade.
    const notReady = card(page, '4:5');
    await expect(notReady).toHaveAttribute('data-episode-state', 'unanswered');
    await expect(notReady).toHaveAttribute('data-playable', 'false');
    await expect(notReady.locator('[data-status-tag]')).toHaveAttribute(
      'data-status-tag',
      'não verificado',
    );
    await expect(notReady).not.toHaveAttribute('aria-label', /baixado|pronto para assistir/);
    await expect(notReady.locator('[data-delete-id="4:5"]')).toBeVisible();

    // Negative sweep across the whole list: only E01 may carry the success token.
    const successRows = await page
      .locator('[data-tv-shelf] [data-card-id]')
      .evaluateAll((nodes) =>
        nodes
          .filter(
            (node) =>
              node.querySelector('[data-status-tag]')?.getAttribute('data-tone') === 'success',
          )
          .map((node) => node.getAttribute('data-card-id')),
      );
    expect(successRows).toEqual(['4:1']);
    const playableRows = await page
      .locator('[data-tv-shelf] [data-card-id][data-playable="true"]')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-card-id')));
    expect(playableRows).toEqual(['4:1']);
  });

  test('screenshots the affected states at the TV ruler (1920x1080)', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== '1920x1080', 'evidence screenshots are taken at 1080p');
    await stubStates(page);
    await page.goto(`/series/${String(detail.id)}`);
    await expect(card(page, '4:1')).toHaveAttribute('data-episode-state', 'downloaded');
    await expect(card(page, '4:2')).toHaveAttribute('data-episode-state', 'unanswered');
    await expect(card(page, '4:3')).toHaveAttribute('data-episode-state', 'failed');
    await capture(page, 'episode-readiness-states-1920x1080.png');
  });

  test('retry: 502 failure -> verifying (during) -> ready+enabled after verdict OK', async ({
    page,
  }, testInfo) => {
    let seasonReads = 0;
    let playbackCalls = 0;
    let released = false;
    const pendingPlayback: Array<() => void> = [];
    const releasePlayback = (): void => {
      released = true;
      for (const release of pendingPlayback.splice(0)) release();
    };
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      return url.hostname === 'localhost' ? route.continue() : route.abort();
    });
    await page.route('**/api/v1/**', (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/api/v1/queue/stream') {
        return route.fulfill({
          status: 200,
          contentType: 'text/event-stream',
          headers: { 'cache-control': 'no-cache' },
          body: STREAM,
        });
      }
      if (pathname === `/api/v1/series/${String(detail.id)}`) {
        seasonReads += 1;
        const ep =
          seasonReads === 1
            ? EPISODES[1]
            : { ...EPISODES[1], status: 'imported', playback: { state: 'ready', reason: null } };
        return json(route, { ...detail, season: SEASON, episodes: [ep] });
      }
      if (pathname === '/api/v1/series') return json(route, []);
      if (pathname === '/api/v1/queue') return json(route, []);
      if (pathname === '/api/v1/queue/swaps') return json(route, []);
      if (pathname === '/api/v1/queue/files') return json(route, []);
      if (pathname === '/api/v1/episodes/902/playback') {
        playbackCalls += 1;
        if (released) return json(route, playable);
        if (playbackCalls === 1) return json(route, { error: 'player_unreachable' }, 502);
        // Hold every later request (including the 400 ms automatic retry) in a queue instead of
        // overwriting a single resolver: releasing resolves them all and future reads immediately.
        return new Promise<void>((resolve) => {
          pendingPlayback.push(() => {
            void json(route, playable).then(resolve);
          });
        });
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

    await page.goto(`/series/${String(detail.id)}`);
    const target = card(page, '4:2');
    // ANTES: neutral, no play/success.
    await expect(target).toHaveAttribute('data-episode-state', 'unanswered');
    await expect(target).toHaveAttribute('data-playable', 'false');
    await expect(target.locator('[data-status-tag]')).toHaveAttribute(
      'data-status-tag',
      'não verificado',
    );
    await expect(target).not.toHaveAttribute('aria-label', /baixado|pronto para assistir/);

    await target.click();
    // DURANTE: verifying in progress, still not downloaded/playable/baixado.
    await expect(target).toHaveAttribute('aria-busy', 'true');
    await expect(target).toHaveAttribute('data-episode-state', 'unanswered');
    await expect(target).toHaveAttribute('data-playable', 'false');
    await expect(target.locator('[data-status-tag]')).not.toHaveAttribute(
      'data-status-tag',
      'baixado',
    );
    await expect(target).not.toHaveAttribute('aria-label', /pronto para assistir/);
    if (testInfo.project.name === '1920x1080') {
      await capture(page, 'episode-readiness-verifying-1920x1080.png');
    }

    // DEPOIS: probe OK + DTO ready update the screen to baixado/success/play; cache invalidated.
    releasePlayback();
    await expect(target).toHaveAttribute('data-episode-state', 'downloaded');
    await expect(target).toHaveAttribute('data-playable', 'true');
    await expect(target).not.toHaveAttribute('aria-busy', 'true');
    await expect(target.locator('[data-status-tag]')).toHaveAttribute('data-status-tag', 'baixado');
    await expect(target.locator('[data-status-tag]')).toHaveAttribute('data-tone', 'success');
    await expect(target).toHaveAttribute('aria-label', /pronto para assistir/);
    expect(playbackCalls).toBeGreaterThanOrEqual(2);
    expect(seasonReads).toBeGreaterThanOrEqual(2);
    if (testInfo.project.name === '1920x1080') {
      await capture(page, 'episode-readiness-ready-1920x1080.png');
    }
  });
});
