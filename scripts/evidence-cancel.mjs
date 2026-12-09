#!/usr/bin/env node
/**
 * Evidência determinística dos dois instantes do cancelamento (spec 32).
 *
 * Só harness: nenhuma linha de apps/**, packages/**, CSS, backend ou infra é tocada e o produto
 * continua com o mesmo comportamento. O stub serve a série gravada em `tests/visual/fixtures` com
 * um único episódio baixando 99%, mantém o hub SSE "live" com uma amostra 99,6% com bytes pendentes
 * e — a diferença que faltava no print do reviewer — SEGURA a resposta do POST de cancelamento até
 * depois da captura. Assim o estado `pending {action:'cancel'}` (badge "cancelando") não desaparece
 * antes do screenshot. A decisão da tag no 1º clique não é alterada: a confirmação continua só
 * armando o botão, e o badge segue "baixando 99%".
 *
 * Uso: node scripts/evidence-cancel.mjs
 * Saída: /tmp/opencode/ui-final-04-primeiro-clique.png (sobrescrito) e
 *        /tmp/opencode/ui-final-05-segundo-clique.png (sobrescrito), com o DOM lido em cada instante.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('@playwright/test');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.EVIDENCE_PORT ?? 5312);
const BASE = `http://localhost:${PORT}`;
const SERIES_ID = 2;
const KEY = '4:9';
const QUEUE_ID = 'q-evidence';
const HASH = 'e980dbf1a2f46bdf7bb7b3ac138d13418d6e0948';
const FIXED_NOW = '2026-12-04T15:00:00.000Z';
const SHOT_BEFORE = '/tmp/opencode/ui-final-04-primeiro-clique.png';
const SHOT_AFTER = '/tmp/opencode/ui-final-05-segundo-clique.png';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Preview do build de produção, numa porta privada: nada é reusado de outro checkout.
 *
 * O build importa — no Vite dev o StrictMode do React executa os effects duas vezes e o
 * `AbortController` de `useEpisodeActions` fica abortado desde o mount, cancelando todo write
 * (inclusive o POST de cancelamento). No build de produção o efeito roda uma vez e o gesto
 * chega à api. Nenhuma linha de produção é alterada: só se escolhe o modo de servir o bundle.
 */
function startVite() {
  const web = path.join(ROOT, 'apps/web');
  if (!existsSync(path.join(web, 'dist/index.html'))) {
    const build = spawnSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], {
      cwd: web,
      stdio: 'inherit',
    });
    if (build.status !== 0) throw new Error(`vite build falhou: ${build.status}`);
  }
  const child = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort'],
    { cwd: web, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += String(chunk);
  });
  child.stdout.on('data', () => {});
  return { child, stderr: () => stderr };
}

async function waitForVite(server) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (server.child.exitCode !== null) {
      throw new Error(`vite saiu com ${server.child.exitCode}: ${server.stderr().slice(-800)}`);
    }
    try {
      const response = await fetch(BASE, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch {
      await sleep(200);
    }
  }
  throw new Error(`vite não subiu em ${BASE}: ${server.stderr().slice(-800)}`);
}

/** A série gravada, com um único episódio: S04E09 baixando 99% sem arquivo local. */
function seriesFixture() {
  const detail = JSON.parse(
    readFileSync(path.join(ROOT, 'tests/visual/fixtures/series-detail.json'), 'utf8'),
  );
  const episode = structuredClone(detail.episodes.find((row) => row.number === 9));
  Object.assign(episode, {
    hasFile: false,
    file: null,
    status: 'downloading',
    aired: true,
    progress: null,
    thumbUrl: null,
    playback: { state: 'no_file', reason: null },
    download: {
      queueItemId: QUEUE_ID,
      state: 'downloading',
      infoHash: HASH,
      phase: 'downloading',
      prepareError: null,
      lastError: null,
    },
  });
  return { ...detail, episodes: [episode] };
}

const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

function queueStream(series) {
  return (
    'retry: 60000\n\n' +
    frame('ready', {}) +
    frame('hub', { state: 'live' }) +
    frame('queue', {
      revision: 1,
      generatedAt: FIXED_NOW,
      count: 1,
      items: [
        {
          id: QUEUE_ID,
          series: { id: SERIES_ID, title: series.titleRomaji },
          releaseId: null,
          season: series.episodes[0].season,
          episodes: [series.episodes[0].number],
          state: 'downloading',
          attempts: 0,
          lastError: null,
          createdAt: FIXED_NOW,
          updatedAt: FIXED_NOW,
          source: {
            indexer: 'nyaa',
            title: 'x S04E09',
            pageUrl: null,
            infoHash: HASH,
            size: 1_000_000,
            category: null,
          },
          timeline: [],
          files: [],
          translation: null,
        },
      ],
    }) +
    frame('progress', {
      topic: 'download.progress',
      seq: 1,
      receivedAt: FIXED_NOW,
      payload: {
        source: 'hub',
        sampledAt: FIXED_NOW,
        count: 1,
        torrents: [
          {
            infoHash: HASH,
            name: 'x S04E09',
            percent: 99.6,
            rateDownload: 2_000_000,
            rateUpload: 0,
            etaSeconds: 5,
            status: 4,
            leftBytes: 4000,
            totalBytes: 1_000_000,
            downloadedBytes: 996_000,
            downloadDir: '/downloads',
            error: 0,
            errorString: '',
          },
        ],
      },
    })
  );
}

/** Stub controlado: a única requisição retardada é o cancelamento, depois do 2º clique. */
async function stubApi(page, series) {
  const state = { cancelCalls: 0 };
  let markSeen;
  state.seen = new Promise((resolve) => {
    markSeen = resolve;
  });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  state.release = () => release();
  state.posts = [];

  const json = (route, body) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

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
        body: queueStream(series),
      });
    }
    state.posts.push(`${method} ${pathname}`);
    if (method === 'POST' && pathname === `/api/v1/queue/${QUEUE_ID}/cancel`) {
      state.cancelCalls += 1;
      markSeen();
      // A resposta fica aberta até o screenshot do 2º clique: é o que mantém
      // `pending {action:'cancel'}` — e portanto o badge "cancelando" — na tela.
      return gate.then(() =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ id: QUEUE_ID, state: 'cancelled' }),
        }),
      );
    }
    if (pathname === `/api/v1/series/${SERIES_ID}`) return json(route, series);
    if (pathname === '/api/v1/series') return json(route, []);
    if (pathname === '/api/v1/queue') return json(route, []);
    if (pathname === '/api/v1/queue/swaps' || pathname === '/api/v1/queue/files') {
      return json(route, []);
    }
    if (/^\/api\/v1\/episodes\/\d+\/playback$/.test(pathname)) {
      return json(route, {
        enabled: false,
        mode: 'none',
        reason: null,
        hash: null,
        file_index: null,
        file_ref: null,
        title: 'Episódio',
        hls_url: null,
        playerUrl: null,
        playerBaseUrl: null,
        playerToken: 't',
        subtitle: { state: 'none', source: 'none', translated: false, track: null },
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
      version: 'evidence',
      indexers: ['animetosho'],
    }),
  );
  return state;
}

/** O que o navegador de fato lê nos dois instantes — badge, aria-label e marcadores do botão. */
function readDom(page) {
  return page.evaluate((key) => {
    const card = document.querySelector(`[data-card-id="${key}"]`);
    const badge = card?.querySelector('.tv-series-status-tag') ?? null;
    const cancel = card?.querySelector('[data-cancel-id]') ?? null;
    const text = (node) => (node?.textContent ?? '').trim();
    return {
      badgeText: text(badge),
      badgeTag: badge?.getAttribute('data-status-tag') ?? null,
      badgeTone: badge?.getAttribute('data-tone') ?? null,
      cardAriaLabel: card?.getAttribute('aria-label') ?? null,
      cardState: card?.getAttribute('data-episode-state') ?? null,
      cancelAriaLabel: cancel?.getAttribute('aria-label') ?? null,
      cancelConfirm: cancel?.getAttribute('data-cancel-confirm') ?? null,
      cancelBusy: cancel?.getAttribute('data-cancel-busy') ?? null,
      cancelDisabled: cancel?.hasAttribute('disabled') ?? null,
      flash: document.body.innerText.includes('Download cancelado'),
    };
  }, KEY);
}

const show = (label, dom, state) =>
  process.stdout.write(
    `${label} badge="${dom.badgeText}" data-status-tag="${dom.badgeTag}" tone="${dom.badgeTone}" ` +
      `card-state="${dom.cardState}" aria-label="${dom.cardAriaLabel}" ` +
      `cancel="${dom.cancelAriaLabel}" confirm=${dom.cancelConfirm} busy=${dom.cancelBusy} ` +
      `disabled=${dom.cancelDisabled} posts=${state.cancelCalls} flash=${dom.flash}\n`,
  );

async function main() {
  const server = startVite();
  let browser;
  try {
    await waitForVite(server);
    const series = seriesFixture();
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
    });
    await page.clock.setFixedTime(new Date(FIXED_NOW));
    const api = await stubApi(page, series);
    await page.goto(`${BASE}/tv/series/${SERIES_ID}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
    await page.waitForSelector(`[data-card-id="${KEY}"]`, { timeout: 20_000 });
    await page.waitForFunction(() => document.querySelector('[data-tv-splash]') === null, null, {
      timeout: 20_000,
    });
    await page.mouse.move(1438, 2);
    await page.waitForFunction(
      (key) =>
        document
          .querySelector(`[data-card-id="${key}"] .tv-series-status-tag`)
          ?.getAttribute('data-status-tag') === 'baixando 99%',
      KEY,
      { timeout: 15_000 },
    );

    const cancel = page.locator(`[data-cancel-id="${KEY}"]`);
    await cancel.click();
    await page.waitForFunction(
      (key) =>
        document.querySelector(`[data-cancel-id="${key}"]`)?.getAttribute('data-cancel-confirm') ===
        'true',
      KEY,
      { timeout: 10_000 },
    );
    await page.waitForTimeout(300);
    const before = await readDom(page);
    show('PRIMEIRO_CLIQUE', before, api);
    if (before.badgeTag !== 'baixando 99%') throw new Error('1º clique: badge não é baixando 99%');
    if (/canceland/i.test(before.badgeText)) throw new Error('1º clique: badge diz Cancelando');
    if (/canceland/i.test(before.cardAriaLabel ?? '')) {
      throw new Error('1º clique: aria-label diz Cancelando');
    }
    if (api.cancelCalls !== 0) throw new Error('1º clique: POST de cancelamento disparado');
    if (before.flash) throw new Error('1º clique: flash "Download cancelado" já visível');
    await page.screenshot({ path: SHOT_BEFORE });
    process.stdout.write(`PRINT_04 ${SHOT_BEFORE}\n`);

    // O 2º clique confirma; a resposta fica pendente até depois da captura.
    const preSecond = await readDom(page);
    if (preSecond.cancelConfirm !== 'true') {
      throw new Error('pergunta de confirmação fechou antes do 2º clique');
    }
    // `node.click()` dispara o handler na própria âncora, sem depender de hit-testing/animação.
    await cancel.evaluate((node) => node.click());
    const seenTimeout = sleep(10_000).then(() => 'timeout');
    const seenResult = await Promise.race([api.seen.then(() => 'seen'), seenTimeout]);
    if (seenResult !== 'seen') {
      const dom = await readDom(page);
      process.stdout.write(
        `DIAGNOSTICO confirm=${dom.cancelConfirm} badge=${dom.badgeTag} posts=${JSON.stringify(api.posts)}\n`,
      );
      throw new Error('2º clique não disparou o POST de cancelamento em 10 s');
    }
    await page.waitForFunction(
      (key) =>
        document
          .querySelector(`[data-card-id="${key}"] .tv-series-status-tag`)
          ?.getAttribute('data-status-tag') === 'cancelando',
      KEY,
      { timeout: 10_000 },
    );
    await page.waitForTimeout(300);
    const after = await readDom(page);
    show('SEGUNDO_CLIQUE', after, api);
    if (after.badgeTag !== 'cancelando' || after.badgeText !== 'cancelando') {
      throw new Error('2º clique: badge não diz cancelando');
    }
    if (!/canceland/i.test(after.cardAriaLabel ?? '')) {
      throw new Error('2º clique: aria-label não diz cancelando');
    }
    if (api.cancelCalls !== 1) throw new Error('2º clique: número de POSTs diferente de 1');
    if (after.cancelBusy !== 'true' || after.cancelDisabled !== true) {
      throw new Error('2º clique: botão não está ocupado/desabilitado');
    }
    if (after.flash) throw new Error('2º clique: flash "Download cancelado" já visível');
    await page.screenshot({ path: SHOT_AFTER });
    process.stdout.write(`PRINT_05 ${SHOT_AFTER}\n`);
    process.stdout.write(
      'VEREDITO EVIDENCIA: PASS — ANTES sem Cancelando e badge baixando 99%; ' +
        'DEPOIS com badge cancelando, um POST e resposta ainda pendente\n',
    );
    api.release();
  } finally {
    if (browser !== undefined) await browser.close();
    server.child.kill('SIGTERM');
  }
}

main().catch((error) => {
  process.stdout.write(`ERRO ${String(error?.stack ?? error).slice(0, 1200)}\n`);
  process.stdout.write('VEREDITO EVIDENCIA: FAIL\n');
  process.exitCode = 1;
});
