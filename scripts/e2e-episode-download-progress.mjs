#!/usr/bin/env node
/**
 * E2E — progresso numérico no botão do EP durante um download real no anime2 (spec 17).
 *
 * Uso: node scripts/e2e-episode-download-progress.mjs
 *
 * Comandos de controle (precheck de hasFile, leitura de releases, POST /queue e polling
 * da fila) rodam DENTRO do container, contra http://127.0.0.1:8481, porque as rotas
 * públicas passam pelo gate efêmero (502 em 30 s). O navegador continua na origem
 * pública, que é onde o SSE `/api/v1/queue/stream` importa.
 *
 * Cenário do operador: o download é iniciado PRIMEIRO e a página da TV é aberta DEPOIS
 * que a fila mostra a linha ativa. O episódio é escolhido entre os candidatos da spec:
 * série 4 S01E01 (id 38) e série 2 S03E04 (id 17), exigindo hasFile=false, já ao ar e
 * release `verdict=accepted` que cubra o episódio. Nada é apagado e nenhum torrent é
 * cancelado. O gatilho é anunciado no canal `anime-tracker` pelo próprio script; se o
 * anúncio falhar, é registrado e a medição continua. Evidências em /tmp/opencode/e2e4-*.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// Resolved from this checkout: `@playwright/test` re-exports `chromium`, so the script runs
// inside a worktree without the absolute path of another checkout. E2E_PLAYWRIGHT_PATH still
// wins for a one-off run against a different install.
const playwrightModule = process.env.E2E_PLAYWRIGHT_PATH ?? '@playwright/test';
const { chromium } = require(playwrightModule);

const API = process.env.E2E_API_URL ?? 'http://anime2.ravipc-cachy.local';
const CONTAINER = process.env.E2E_CONTAINER ?? 'anime2-anime-tracker';
const INTERNAL_API = 'http://127.0.0.1:8481';
const CANDIDATES = [
  { seriesId: 4, season: 1, number: 1, episodeId: 38 },
  { seriesId: 2, season: 3, number: 4, episodeId: 17 },
];
const ACTIVE_STATES = new Set([
  'queued',
  'preparing',
  'waiting',
  'published',
  'downloading',
  'cancelling',
]);
const LOG = '/tmp/opencode/e2e4-operador.log';
const SHOT_BEFORE = '/tmp/opencode/e2e4-before.png';
const SHOT_DURING = '/tmp/opencode/e2e4-during.png';
const SHOT_AFTER = '/tmp/opencode/e2e4-after.png';
const TOKEN_PATH = '/home/ravi/.config/event-hub/mesh-token';
const NRV = '/home/ravi/.opencode/bin/nrv';
const CHANNEL = 'anime-tracker';
const WINDOW_MS = 180_000;
const POLL_MS = 1_000;
const TRIGGER_LEAD_MS = 15_000;

let seriesId = null;
let tvUrl = API;
let cardId = null;
let cardSeason = null;
let cardEpisode = null;
let releaseId = null;

const T0 = Date.now();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const elapsed = () => `+${((Date.now() - T0) / 1000).toFixed(1)}s`;

function log(line) {
  const text = `${new Date().toISOString()} ${elapsed()} ${line}`;
  appendFileSync(LOG, `${text}\n`);
  process.stdout.write(`${text}\n`);
}

/**
 * Todo comando de controle roda dentro do container: docker exec ... node -e fetch(127.0.0.1:8481).
 * A resposta volta como JSON `{status, text}` para o processo host decidir; nada é
 * executado na origem pública além do navegador.
 */
function internalApi(path, { method = 'GET', body, timeout = 120_000, quiet = false } = {}) {
  const inline = `
const path = ${JSON.stringify(path)};
const method = ${JSON.stringify(method)};
const body = ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))};
fetch('${INTERNAL_API}' + path, {
  method,
  headers: body === undefined ? undefined : { 'content-type': 'application/json' },
  body,
  signal: AbortSignal.timeout(${Math.max(1_000, timeout - 2_000)}),
}).then(async (response) => {
  process.stdout.write(JSON.stringify({ status: response.status, text: await response.text() }));
}).catch((error) => {
  process.stdout.write(JSON.stringify({ error: String(error) }));
});
`;
  const result = spawnSync('docker', ['exec', CONTAINER, 'node', '-e', inline], {
    encoding: 'utf8',
    timeout,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error)
    throw new Error(`internal ${method} ${path}: docker exec falhou: ${result.error}`);
  if (result.status !== 0)
    throw new Error(
      `internal ${method} ${path}: exit=${result.status} err=${String(result.stderr ?? '').slice(0, 500)}`,
    );
  let parsed;
  try {
    parsed = JSON.parse(result.stdout.trim());
  } catch {
    throw new Error(
      `internal ${method} ${path}: stdout inválido ${String(result.stdout).slice(0, 300)}`,
    );
  }
  if (parsed.error) throw new Error(`internal ${method} ${path}: ${parsed.error}`);
  if (![200, 202].includes(parsed.status))
    throw new Error(
      `internal ${method} ${path}: HTTP ${parsed.status} ${String(parsed.text).slice(0, 500)}`,
    );
  if (!quiet)
    log(
      `INTERNAL ${method} ${path} status=${parsed.status} cmd='docker exec ${CONTAINER} node -e fetch(${INTERNAL_API}${path})' out=${String(parsed.text).slice(0, 400)}`,
    );
  return { status: parsed.status, json: parsed.text ? JSON.parse(parsed.text) : null };
}

/** Escolhe o primeiro candidato sem arquivo, já ao ar, com release aceita e sem linha ativa. */
async function chooseTarget() {
  const queueJson = (await internalApi('/api/v1/queue', { quiet: true })).json;
  const rows = Array.isArray(queueJson) ? queueJson : (queueJson.items ?? []);
  for (const candidate of CANDIDATES) {
    const label = `serie=${candidate.seriesId} S${String(candidate.season).padStart(2, '0')}E${String(candidate.number).padStart(2, '0')} episodioId=${candidate.episodeId}`;
    let series;
    try {
      series = (await internalApi(`/api/v1/series/${candidate.seriesId}`)).json;
    } catch (error) {
      log(`PRECHECK ${label}: serie ilegível (${String(error).slice(0, 200)}), pulando`);
      continue;
    }
    const episode = (Array.isArray(series.episodes) ? series.episodes : []).find(
      (entry) => entry.season === candidate.season && entry.number === candidate.number,
    );
    if (!episode || episode.id !== candidate.episodeId) {
      log(`PRECHECK ${label}: episódio não confere (${episode?.id ?? 'ausente'}), pulando`);
      continue;
    }
    if (episode.hasFile !== false) {
      log(`PRECHECK ${label}: hasFile=${episode.hasFile}; pulando, sem DELETE de arquivo`);
      continue;
    }
    if (episode.aired === false || (episode.airDate && Date.parse(episode.airDate) > Date.now())) {
      log(`PRECHECK ${label}: ainda não foi ao ar (airDate=${episode.airDate}), pulando`);
      continue;
    }
    let releases;
    try {
      const data = (
        await internalApi(`/api/v1/series/${candidate.seriesId}/releases`, { timeout: 240_000 })
      ).json;
      releases = Array.isArray(data) ? data : (data.releases ?? []);
    } catch (error) {
      log(`PRECHECK ${label}: releases ilegível (${String(error).slice(0, 200)}), pulando`);
      continue;
    }
    const usable = releases
      .filter(
        (entry) =>
          entry.verdict === 'accepted' &&
          entry.infoHash &&
          (entry.parsed?.episodes ?? []).length === 1 &&
          (entry.parsed?.episodes ?? []).includes(candidate.number),
      )
      .sort((a, b) => (b.seeders ?? -1) - (a.seeders ?? -1) || (a.size ?? 0) - (b.size ?? 0));
    if (!usable.length) {
      log(`PRECHECK ${label}: nenhuma release verdict=accepted cobrindo o episódio; pulando`);
      continue;
    }
    const release = usable[0];
    const infoHash = String(release.infoHash).toLowerCase();
    const active = rows.filter(
      (row) =>
        String(row.source?.infoHash ?? '').toLowerCase() === infoHash &&
        ACTIVE_STATES.has(row.state),
    );
    if (active.length) {
      log(
        `PRECHECK ${label}: release ${release.id} já tem linha ativa ${active.map((row) => row.id).join(',')}; pulando`,
      );
      continue;
    }
    log(
      `PRECHECK_ALVO ${label} hasFile=${episode.hasFile} aired=${episode.aired} status=${episode.status} airDate=${episode.airDate} download=${JSON.stringify(episode.download)}`,
    );
    log(
      `PRECHECK_RELEASE id=${release.id} verdict=${release.verdict} episodios=${JSON.stringify(release.parsed?.episodes)} infoHash=${infoHash} seeders=${release.seeders} titulo=${release.title}`,
    );
    log(`PRECHECK_FILA hash=${infoHash} linhasAtivas=${active.length}; sem apagar/cancelar nada`);
    return { ...candidate, episode, release, infoHash };
  }
  throw new Error(
    'nenhum candidato reúne episódio sem arquivo, já ao ar, release aceita e sem linha ativa; abortando sem apagar nada',
  );
}

/** Percentual de um frame SSE cru, para correlacionar com a amostra do hub. */
function percentFromFrame(raw, infoHash) {
  try {
    const data = JSON.parse(raw);
    const payload = data.payload ?? data;
    const torrent = (payload.torrents ?? []).find(
      (entry) => String(entry.info_hash ?? entry.infoHash ?? '').toLowerCase() === infoHash,
    );
    return typeof torrent?.percent === 'number' ? torrent.percent : null;
  } catch {
    return null;
  }
}

function hubUrl() {
  if (process.env.E2E_HUB_URL) return process.env.E2E_HUB_URL;
  const inspected = spawnSync(
    'docker',
    [
      'inspect',
      '--format',
      '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',
      'anime2-hub',
    ],
    { encoding: 'utf8', timeout: 8_000 },
  );
  const ip = inspected.status === 0 ? inspected.stdout.trim().split('\n')[0] : '';
  return ip ? `http://${ip}:8095` : 'http://172.23.0.8:8095';
}

/** Abre o SSE cru do hub antes do POST: é a amostra independente do navegador. */
function startHubStream(url) {
  const state = {
    url,
    status: null,
    ready: false,
    frames: [],
    samples: [],
    error: null,
    stop: () => {},
  };
  const controller = new AbortController();
  state.stop = () => controller.abort();
  (async () => {
    try {
      const response = await fetch(`${url}/stream?topic=download.progress`, {
        headers: { accept: 'text/event-stream' },
        signal: controller.signal,
      });
      state.status = response.status;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const frame = (raw) => {
        const event = /^event:\s*(.*)$/m.exec(raw)?.[1] ?? null;
        const dataLine = raw
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        if (event === 'ready') state.ready = true;
        if (!dataLine) return;
        let data;
        try {
          data = JSON.parse(dataLine);
        } catch {
          return;
        }
        // O hub entrega `event: message` com o envelope `{topic, seq, receivedAt, payload}`;
        // o relay da API e este script precisam ler `payload`, não o envelope.
        const payload = data.payload ?? data;
        state.frames.push({
          t: Date.now(),
          event,
          keys: Object.keys(data),
          payloadKeys: Object.keys(payload),
        });
        if (!Array.isArray(payload.torrents)) return;
        for (const torrent of payload.torrents) {
          if (typeof torrent?.percent !== 'number') continue;
          state.samples.push({
            t: Date.now(),
            sampledAt: payload.sampled_at ?? payload.sampledAt ?? null,
            infoHash: String(torrent.info_hash ?? '').toLowerCase(),
            percent: torrent.percent,
            status: torrent.status ?? null,
            rateDownload: torrent.rate_download ?? null,
          });
        }
        if (state.samples.length > 4000) state.samples.splice(0, state.samples.length - 4000);
      };
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let cut;
        while ((cut = buffer.indexOf('\n\n')) >= 0) {
          frame(buffer.slice(0, cut));
          buffer = buffer.slice(cut + 2);
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) state.error = String(error);
    }
  })();
  return state;
}

/** Fila da API a cada segundo, desde antes do POST (assim o ANTES também é medido). */
function startQueuePoll(getTarget) {
  const state = { rows: [], error: null, stop: false };
  (async () => {
    while (!state.stop) {
      try {
        const json = (await internalApi('/api/v1/queue', { quiet: true })).json;
        const rows = Array.isArray(json) ? json : (json.items ?? []);
        const target = getTarget();
        const hit = rows.find(
          (row) =>
            (target.id && row.id === target.id) ||
            (target.infoHash && row.source?.infoHash?.toLowerCase() === target.infoHash),
        );
        state.rows.push({
          t: Date.now(),
          state: hit?.state ?? null,
          phase: hit?.phase ?? null,
          attempts: hit?.attempts ?? null,
          id: hit?.id ?? null,
          infoHash: hit?.source?.infoHash?.toLowerCase() ?? null,
          queueTotal: rows.length,
        });
        if (state.rows.length > 2000) state.rows.splice(0, state.rows.length - 2000);
      } catch (error) {
        state.error = String(error);
      }
      await sleep(POLL_MS);
    }
  })();
  return state;
}

/** Instala um espelho dos frames EventSource sem alterar o comportamento da aplicação. */
const INSTALL_SSE_PROBE = () => {
  window.__e2eSse = [];
  window.__e2eSseCtor = [];
  const Native = window.EventSource;
  if (typeof Native !== 'function') return;
  window.EventSource = class E2EEventSource extends Native {
    constructor(url, options) {
      super(url, options);
      window.__e2eSseCtor.push({ t: Date.now(), url: String(url) });
      for (const name of [
        'ready',
        'snapshot',
        'queue',
        'progress',
        'lag',
        'hub',
        'error',
        'open',
      ]) {
        this.addEventListener(name, (event) => {
          const frames = window.__e2eSse;
          frames.push({
            t: Date.now(),
            name,
            url: String(url),
            data: typeof event.data === 'string' ? event.data.slice(0, 4000) : null,
          });
          if (frames.length > 1500) frames.splice(0, frames.length - 1500);
        });
      }
    }
  };
};

async function measureCard(page) {
  return page.evaluate((cardId) => {
    const card = document.querySelector(`[data-card-id="${cardId}"]`);
    if (!card) return { found: false };
    const attrs = (node) =>
      node === null || node === undefined
        ? null
        : Object.fromEntries(
            [...node.attributes].map((attribute) => [attribute.name, attribute.value]),
          );
    const download = card.querySelector('.tv-series-download');
    const cancel = card.querySelector('.tv-series-cancel');
    const ring = card.querySelector('.tv-series-cancel-progress');
    const percentRaw =
      cancel?.getAttribute('data-download-progress') ??
      download?.getAttribute('data-download-progress') ??
      card.getAttribute('data-download-progress') ??
      null;
    return {
      found: true,
      card: attrs(card),
      downloadButton: attrs(download),
      cancelButton: attrs(cancel),
      progressAttr: percentRaw,
      progressPercent: percentRaw === null ? null : Number.parseFloat(percentRaw),
      ringPresent: ring !== null,
      downloadBusy: download?.getAttribute('data-download-busy') ?? null,
      cancelBusy: cancel?.getAttribute('data-download-busy') ?? null,
      ariaLabel: card.getAttribute('aria-label'),
    };
  }, cardId);
}

async function sseSummary(page) {
  return page.evaluate(() => {
    const frames = window.__e2eSse ?? [];
    const counts = {};
    let firstProgress = null;
    let lastProgress = null;
    for (const frame of frames) {
      counts[frame.name] = (counts[frame.name] ?? 0) + 1;
      if (frame.name === 'progress') {
        if (firstProgress === null) firstProgress = frame.data;
        lastProgress = frame.data;
      }
    }
    const constructed = window.__e2eSseCtor ?? [];
    return {
      count: frames.length,
      counts,
      firstProgress,
      lastProgress,
      constructed: constructed.length,
      constructedUrls: constructed.map((entry) => entry.url),
      lastAt: frames.at(-1)?.t ?? null,
    };
  });
}

function announceTrigger(iso) {
  const text = `[E2E progresso EP] gatilho POST /api/v1/queue (release ${releaseId}, S${String(cardSeason).padStart(2, '0')}E${String(cardEpisode).padStart(2, '0')}, série ${seriesId}) exatamente às ${iso}; medindo card do EP, fila e SSE por até ${String(WINDOW_MS / 1000)} s.`;
  try {
    const token = readFileSync(TOKEN_PATH, 'utf8').trim();
    const result = spawnSync(NRV, ['chat', 'send', '--name', 'opencode', '--text', text, CHANNEL], {
      env: { ...process.env, NERVATURE_TOKEN: token },
      encoding: 'utf8',
      timeout: 15_000,
    });
    log(
      `CHAT canal=${CHANNEL} texto="${text}" exit=${result.status} out=${String(result.stdout ?? '')
        .trim()
        .slice(0, 300)} err=${String(result.stderr ?? '')
        .trim()
        .slice(0, 300)}`,
    );
    if (result.status !== 0)
      log(`CHAT falhou (hub local fora do ar provável) — registrado, continuando sem anúncio`);
  } catch (error) {
    log(`CHAT indisponível: ${String(error).slice(0, 300)} — registrado, continuando sem anúncio`);
  }
}

async function main() {
  writeFileSync(LOG, '');
  const chosen = await chooseTarget();
  seriesId = chosen.seriesId;
  cardSeason = chosen.season;
  cardEpisode = chosen.number;
  cardId = `${cardSeason}:${cardEpisode}`;
  releaseId = chosen.release.id;
  const { episode, infoHash } = chosen;
  tvUrl = `${API}/tv/series/${seriesId}`;
  log(
    `INICIO api=${API} tv=${tvUrl} card=${cardId} serie=${seriesId} release=${releaseId} infoHash=${infoHash}`,
  );
  if (process.env.E2E_PRECHECK_ONLY === '1') {
    log('PRECHECK_ONLY encerrado sem POST, sem navegador e sem download');
    return;
  }

  const target = { id: null, infoHash };
  const hub = startHubStream(hubUrl());
  const queue = startQueuePoll(() => target);
  log(`HUB stream=${hub.url} iniciado; fila iniciada`);

  const browser = await chromium.launch({ headless: true });
  const streamResponses = [];
  const pageErrors = [];

  async function openPage(label) {
    const newPage = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    newPage.on('response', async (response) => {
      if (!response.url().includes('/api/v1/queue/stream')) return;
      const entry = { t: Date.now(), label, status: response.status(), url: response.url() };
      streamResponses.push(entry);
      if (!response.ok()) {
        try {
          entry.body = (await response.text()).slice(0, 1500);
        } catch (error) {
          entry.bodyError = String(error).slice(0, 300);
        }
      }
    });
    newPage.on('requestfailed', (request) => {
      if (request.url().includes('/api/v1/queue/stream')) {
        pageErrors.push({ t: Date.now(), label, error: request.failure()?.errorText ?? 'failed' });
      }
    });
    await newPage.addInitScript(INSTALL_SSE_PROBE);
    await newPage.goto(tvUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await newPage.waitForSelector(`[data-card-id="${cardId}"]`, { timeout: 20_000 });
    await sleep(1500);
    log(`PAGINA ${label} aberta em=${new Date().toISOString()}`);
    return newPage;
  }

  let page = await openPage('ANTES');
  const before = await measureCard(page);
  log(`ANTES card=${JSON.stringify(before)}`);
  if (!before.found) throw new Error(`card ${cardId} não encontrado`);
  if (before.progressAttr !== null || before.ringPresent) {
    log('ANTES: aviso — card já traz progresso/anel antes do gatilho');
  }
  if (!before.downloadButton) {
    log(
      `ANTES: divergência da premissa da spec — hasFile=${episode.hasFile}, estado=${before.card?.['data-episode-state']}; não há botão de download para medir, apenas ${Object.keys(before.cancelButton ?? {}).length ? 'cancelar' : 'outro controle'}`,
    );
  }
  await page.screenshot({ path: SHOT_BEFORE });
  log(`PRINT before=${SHOT_BEFORE}`);
  await page.close();
  log('PAGINA ANTES fechada antes do POST');

  const triggerAt = Date.now() + TRIGGER_LEAD_MS;
  announceTrigger(new Date(triggerAt).toISOString());
  while (Date.now() < triggerAt) await sleep(100);
  const postAt = Date.now();
  const created = await internalApi('/api/v1/queue', {
    method: 'POST',
    body: { releaseId, season: cardSeason, episodes: [cardEpisode] },
  });
  const body = created.json;
  log(
    `GATILHO POST /api/v1/queue status=${created.status} em=${new Date(postAt).toISOString()} atraso=${postAt - triggerAt}ms body=${JSON.stringify(body).slice(0, 900)}`,
  );
  if (![200, 202].includes(created.status)) {
    throw new Error(`POST /api/v1/queue recusado: HTTP ${created.status} ${JSON.stringify(body)}`);
  }
  target.id = body.id;
  log(`TARGET queueItemId=${target.id} infoHash=${body.source?.infoHash ?? infoHash}`);

  const activeStates = [...ACTIVE_STATES];
  const activeDeadline = Date.now() + 90_000;
  let activeRow = null;
  while (Date.now() < activeDeadline) {
    activeRow = queue.rows.find(
      (row) =>
        row.id === target.id && row.infoHash === infoHash && activeStates.includes(row.state ?? ''),
    );
    if (activeRow) break;
    await sleep(500);
  }
  if (!activeRow) {
    throw new Error(
      `fila nunca mostrou linha ativa (${activeStates.join('/')}) com infoHash=${infoHash}; últimas=${JSON.stringify(queue.rows.slice(-5))}`,
    );
  }
  log(
    `FILA ativa id=${activeRow.id} state=${activeRow.state} phase=${activeRow.phase} infoHash=${activeRow.infoHash} em=${new Date().toISOString()}`,
  );
  page = await openPage('DURANTE');

  const deadline = Date.now() + WINDOW_MS;
  log(
    `JANELA DURANTE iniciada em=${new Date().toISOString()} ate=${new Date(deadline).toISOString()} (${WINDOW_MS / 1000}s)`,
  );
  let firstHubPositive = null;
  let firstButtonPositive = null;
  let firstMatchingHub = null;
  let positiveButtonPolls = 0;
  let polls = 0;
  let duringShot = false;
  let terminalSeenAt = null;
  let after = null;
  let lastQueue = null;
  let lastSse = null;
  let prevButton = null;

  while (Date.now() < deadline) {
    const card = await measureCard(page);
    const sse = await sseSummary(page);
    lastSse = sse;
    const q = queue.rows.filter((row) => row.id === target.id).at(-1) ?? null;
    lastQueue = q;
    const matching = hub.samples.filter((sample) => sample.infoHash === infoHash);
    const hubPositive = matching.find((sample) => sample.percent > 0);
    const latestHub = matching.at(-1) ?? null;
    const signature = [
      card.progressAttr,
      card.ringPresent,
      card.downloadBusy,
      card.cancelBusy,
      card.card?.['data-episode-state'],
      card.cancelButton?.['data-download-progress'],
    ].join('|');
    if (prevButton !== null && signature !== prevButton) {
      log(
        `BOTAO_MUDOU de="${prevButton}" para="${signature}" queue=${q?.state ?? '-'}/${q?.phase ?? '-'} hubPct=${latestHub?.percent ?? '-'} hubStatus=${latestHub?.status ?? '-'} sseProgress=${String(sse.lastProgress ?? null).slice(0, 300)}`,
      );
    }
    prevButton = signature;
    if (hubPositive && firstHubPositive === null) {
      firstHubPositive = { ...hubPositive, relativeMs: hubPositive.t - postAt };
      log(
        `HUB primeiro percent>0 em +${firstHubPositive.relativeMs}ms percent=${firstHubPositive.percent} hash=${hubPositive.infoHash}`,
      );
    }
    if (matching.length && firstMatchingHub === null) {
      firstMatchingHub = { ...matching[0], relativeMs: matching[0].t - postAt };
    }
    polls += 1;
    log(
      `POLL ${polls} t=${Date.now() - postAt}ms queue=${q?.state ?? '-'}/${q?.phase ?? '-'} hubN=${matching.length} hubPct=${hubPositive?.percent ?? '-'} btn=${card.progressAttr ?? '-'} ring=${card.ringPresent} busyDownload=${card.downloadBusy ?? '-'} busyCancel=${card.cancelBusy ?? '-'} sseCtor=${sse.constructed} sseN=${sse.count} sseProgress=${sse.counts.progress ?? 0}`,
    );
    if (card.progressPercent !== null && card.progressPercent > 0 && firstButtonPositive === null) {
      firstButtonPositive = {
        t: Date.now(),
        relativeMs: Date.now() - postAt,
        percent: card.progressPercent,
        ringPresent: card.ringPresent,
        busyDownload: card.downloadBusy,
        busyCancel: card.cancelBusy,
        ariaLabel: card.ariaLabel,
      };
      const ssePct = percentFromFrame(sse.lastProgress ?? '', infoHash);
      log(
        `CORRELACAO agora=${new Date(firstButtonPositive.t).toISOString()} hub={at:${firstHubPositive ? new Date(firstHubPositive.t).toISOString() : '-'},percent:${firstHubPositive?.percent ?? '-'}} sse={at:${sse.lastAt ? new Date(sse.lastAt).toISOString() : '-'},percent:${ssePct ?? '-'},frames:${sse.count}} fila={at:${new Date(q?.t ?? Date.now()).toISOString()},state:${q?.state ?? '-'},phase:${q?.phase ?? '-'}} botao={at:${new Date(firstButtonPositive.t).toISOString()},progress:${card.progressAttr},ring:${card.ringPresent}} busyDownload=${card.downloadBusy ?? 'ausente'}`,
      );
      log(
        `ASSERCAO_NEGATIVA data-download-busy=${card.downloadBusy ?? 'ausente'} (ausente exigido com amostra), cancelBusy=${card.cancelBusy ?? 'ausente'}`,
      );
      log(`BOTAO primeiro percent>0: ${JSON.stringify(firstButtonPositive)}`);
    }
    if (card.progressPercent !== null && card.progressPercent > 0 && card.ringPresent) {
      positiveButtonPolls += 1;
      if (!duringShot) {
        await page.screenshot({ path: SHOT_DURING });
        duringShot = true;
        log(`PRINT during=${SHOT_DURING}`);
      }
    }
    if (['importing', 'imported'].includes(q?.state ?? '')) {
      if (terminalSeenAt === null) {
        terminalSeenAt = Date.now();
        log(`QUEUE terminal ${q.state} em +${Date.now() - postAt}ms`);
      }
      if (Date.now() - terminalSeenAt >= 3_000) {
        after = await measureCard(page);
        break;
      }
    }
    await sleep(POLL_MS);
  }

  if (after === null) after = await measureCard(page);
  if (!duringShot) {
    await page.screenshot({ path: SHOT_DURING });
    log(`PRINT during=${SHOT_DURING} (sem progresso numérico observado; imagem do fim da janela)`);
  }
  await page.screenshot({ path: SHOT_AFTER });
  log(`DEPOIS queue=${lastQueue?.state ?? '-'} card=${JSON.stringify(after)}`);
  log(
    `DEPOIS progressoDesapareceu=${after.progressAttr === null && !after.ringPresent} estadoAntes=${before.card?.['data-episode-state'] ?? '-'} estadoDepois=${after.card?.['data-episode-state'] ?? '-'} botaoAntes=${JSON.stringify(before.downloadButton)} botaoDepois=${JSON.stringify(after.downloadButton)}`,
  );
  log(`PRINT after=${SHOT_AFTER}`);

  const sseStatus = streamResponses.map((entry) => ({
    relativeMs: entry.t - postAt,
    pagina: entry.label,
    status: entry.status,
    body: entry.body ?? null,
    bodyError: entry.bodyError ?? null,
  }));
  const sse502 = sseStatus.filter((entry) => entry.status >= 500);
  const matchingSamples = hub.samples.filter((sample) => sample.infoHash === infoHash);
  const positiveHub = matchingSamples.filter((sample) => sample.percent > 0);
  const counts = {
    polls,
    hubFrames: hub.frames.length,
    hubSamples: hub.samples.length,
    hubSamplesMatching: matchingSamples.length,
    hubSamplesPositive: positiveHub.length,
    maxHubPercent: matchingSamples.reduce((max, sample) => Math.max(max, sample.percent), 0),
    browserSseFrames: lastSse?.count ?? 0,
    browserSseByEvent: lastSse?.counts ?? {},
    browserEventSourceCtor: lastSse?.constructed ?? 0,
    browserStreamResponses: sseStatus.length,
    browserStream5xx: sse502.length,
    positiveButtonPolls,
  };
  log(`CONTAGENS ${JSON.stringify(counts)}`);
  log(`SSE_STREAM ${JSON.stringify(sseStatus)}`);
  log(`SSE_ERRORS ${JSON.stringify(pageErrors)}`);
  log(`SSE_EVENTSOURCE ${JSON.stringify(lastSse?.constructedUrls ?? [])}`);
  log(`SSE_PRIMEIRO_PROGRESS ${JSON.stringify(lastSse?.firstProgress ?? null).slice(0, 900)}`);
  log(`SSE_ULTIMO_PROGRESS ${JSON.stringify(lastSse?.lastProgress ?? null).slice(0, 900)}`);
  log(`HUB_ESTADO ready=${hub.ready} status=${hub.status} erro=${hub.error ?? 'nenhum'}`);
  log(`HUB_FRAMES ${JSON.stringify(hub.frames.slice(0, 10))}`);

  const sseOk = sseStatus.some((entry) => entry.status === 200);
  const framesOk = (lastSse?.counts?.queue ?? 0) > 0 && (lastSse?.counts?.progress ?? 0) > 0;
  const busyAbsent =
    firstButtonPositive?.busyDownload === null && firstButtonPositive?.ringPresent === true;
  const pass = firstButtonPositive !== null && sseOk && framesOk && busyAbsent;
  log(
    `CRITERIO pass=${pass} numeroReal=${firstButtonPositive?.percent ?? '-'} sse200=${sseOk} framesQueueProgress=${framesOk} busyAusente=${busyAbsent} filaTerminal=${lastQueue?.state ?? '-'} progressoDesapareceu=${after.progressAttr === null && !after.ringPresent}`,
  );
  let culprit = null;
  if (!pass) {
    if (firstButtonPositive === null) {
      if (sseStatus.length === 0) {
        culprit =
          'o navegador nunca abriu /api/v1/queue/stream (0 requisições): sem viewer, a API não subscreve o hub e o card não recebe progresso';
      } else if (sse502.length > 0 && (lastSse?.counts?.progress ?? 0) === 0) {
        culprit = `SSE 502: ${sse502.length} resposta(s) 5xx em /api/v1/queue/stream; nenhum frame progress chegou ao navegador`;
      } else if (positiveHub.length === 0) {
        culprit = 'sem amostra com percent>0 no hub para o infoHash da release';
      } else if ((lastSse?.counts?.progress ?? 0) === 0) {
        culprit =
          'hub amostrou percent>0, mas o relay /api/v1/queue/stream não entregou frame progress';
      } else {
        culprit =
          'frame progress chegou ao navegador, mas o front não pintou o número no botão (filtro isStale/hubLive/transferForEpisode)';
      }
    } else if (!sseOk) {
      culprit = 'número apareceu, mas nenhuma resposta 200 em /api/v1/queue/stream foi vista';
    } else if (!framesOk) {
      culprit = 'stream 200, mas sem frames queue+progress no navegador';
    } else if (!busyAbsent) {
      culprit = 'número apareceu, mas data-download-busy não desapareceu ou o anel está ausente';
    }
    if ((lastQueue?.state ?? '') === '') culprit = `POST não iniciou download: ${culprit}`;
  }
  log(`PRINTS before=${SHOT_BEFORE} during=${SHOT_DURING} after=${SHOT_AFTER} log=${LOG}`);
  log(
    `VEREDITO ${pass ? 'E2E: PASS' : 'E2E: FAIL'} ${culprit ?? 'progresso numérico apareceu no botão durante o download'}`,
  );
  hub.stop();
  queue.stop = true;
  await browser.close();
}

main().catch((error) => {
  log(`ERRO ${String(error?.stack ?? error).slice(0, 1200)}`);
  log('VEREDITO E2E: FAIL — erro antes de completar a medição');
  process.exitCode = 1;
});
