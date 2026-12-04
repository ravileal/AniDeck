#!/usr/bin/env node
/*
 * Does the subtitle appear while the episode is still downloading?
 *
 * Why a browser: the caption never travels in the api's answer. `/playback` carries a badge
 * (`subtitle.state`) and the player derives the track from the file itself — it lists
 * `/subtitles`, asks `POST /translate` when the file has no pt-BR track and paints the cue from
 * `video.currentTime` in its own layer (`.pl-captions`, not a `<track>` element, so
 * `video.textTracks` is empty by design). The only honest measurement of "a caption is on
 * screen" is the painted text at a given playhead position.
 *
 * The case that motivated it: an episode whose torrent is still downloading answered an empty
 * track list on the first probe and cached it, so the whole episode played with no subtitle at
 * all — including the ones whose file already carried a pt-BR track (see
 * `torrent-play-poc/app/stream.py`, `_probe_subtitle_streams`).
 *
 *   node scripts/check-player-subtitles.mjs --base http://127.0.0.1:8481 --series 1 --episode 1
 *   node scripts/check-player-subtitles.mjs --base http://anime.localhost --series 5 --episode 3 \
 *     --expect "legenda em português"
 *
 * Flags: --base (default http://127.0.0.1:8481), --series (default 5), --episode <n> (episode
 * number, default 1), --expect <text> (substring one painted cue must carry), --seconds <n>
 * (sampling window, default 30), --headless 0 (headed, needs a display), --keep-open 1 (leaves
 * the browser open for inspection).
 *
 * Exit code 0 only when the video reached `readyState >= 3`, `currentTime` advanced by more than
 * 1.5 s and at least one painted cue was non-empty (and matched `--expect`, when given).
 */
import { chromium } from '@playwright/test';

const flag = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? fallback : process.argv[at + 1];
};

const base = flag('base', 'http://127.0.0.1:8481').replace(/\/+$/, '');
const series = flag('series', '5');
const episode = Number(flag('episode', '1'));
const expect = flag('expect', '');
const seconds = Number(flag('seconds', '30'));
const headless = flag('headless', '1') !== '0';
const keepOpen = flag('keep-open', '0') === '1';
const code = `S01E${String(episode).padStart(2, '0')}`;
/** The row's own label: the season screen paints `E02` and the queue `S01E02`. */
const label = new RegExp('Assistir\\s+(?:S\\d+)?E0?' + episode + '\\b');

const die = (sentence) => {
  console.error(`FAIL: ${sentence}`);
  process.exit(1);
};

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  headless,
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

/** The `/playback` answers of the run: the credential and the hash the player is opening. */
const playbacks = [];
page.on('response', (response) => {
  if (!response.url().includes('/playback')) return;
  void response
    .json()
    .then((body) => playbacks.push(body))
    .catch(() => {});
});

/**
 * The pair the player really opened, read from its own master playlist request: the answer's
 * `hash` and the token it appends. Independent of `/playback`, which the page may answer from a
 * cache of its own.
 */
const opened = [];
page.on('request', (request) => {
  const match = /\/hls\/([0-9a-f]{40})\/(\d+)\/master\.m3u8(?:\?(.*))?$/.exec(request.url());
  if (match === null) return;
  const query = new URLSearchParams(match[3] ?? '');
  opened.push({ hash: match[1], index: Number(match[2]), token: query.get('token') ?? '' });
});

/** Every subtitle answer of the run, so a 503 or a 409 names itself instead of hiding. */
const subtitles = [];
page.on('response', (response) => {
  const url = response.url();
  const at = url.indexOf('/player/');
  if (at === -1) return;
  const path = url.slice(at + '/player'.length).split('?')[0];
  if (!path.includes('/subtitles') && !path.includes('/translate')) return;
  subtitles.push({ path, status: response.status() });
});

const mse = await (async () => {
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  return page.evaluate(async () => {
    const source = new MediaSource();
    const video = document.createElement('video');
    video.muted = true;
    video.style.cssText = 'position:fixed;width:2px;height:2px;opacity:0';
    document.body.appendChild(video);
    const verdict = await new Promise((resolve) => {
      source.addEventListener('sourceopen', () => resolve('ok'), { once: true });
      video.src = URL.createObjectURL(source);
      video.load();
      video.play().catch(() => {});
      setTimeout(() => resolve(`no sourceopen (readyState=${source.readyState})`), 3000);
    });
    video.remove();
    return verdict;
  });
})();

if (mse !== 'ok') {
  await browser.close();
  die(
    `this browser never opened a MediaSource (${mse}); it cannot play HLS at all. ` +
      'Point CHROMIUM_PATH at a full chromium/chrome, not the headless_shell build.',
  );
}

await page.goto(`${base}/series/${series}`, { waitUntil: 'networkidle' });
const buttons = page.getByRole('button', { name: label });
await buttons.first().click({ timeout: 20000 });
await page.waitForSelector('video', { timeout: 30000 });

/**
 * One reading of the player: the playhead, the painted cue and what the file offers.
 *
 * `caption` is the library's own layer. `chosen` is the row the subtitle menu marks, which is
 * how the track the player actually selected is named without trusting the api's badge.
 */
const sample = () =>
  page.evaluate(() => {
    const video = document.querySelector('video');
    if (video === null) return null;
    const layers = Array.from(document.querySelectorAll('.pl-captions'));
    const caption = layers
      .map((node) => (node.textContent ?? '').trim())
      .filter((text) => text !== '')
      .join(' | ');
    const chosenNode = document.querySelector('.pl-menu-item[aria-selected="true"]');
    const track = video.textTracks?.[0] ?? null;
    const cue =
      track !== null && track.activeCues !== null && track.activeCues.length > 0
        ? String(track.activeCues[0].text ?? '').trim()
        : '';
    return {
      readyState: video.readyState,
      currentTime: Number(video.currentTime.toFixed(2)),
      duration: Number.isFinite(video.duration) ? Number(video.duration.toFixed(2)) : null,
      paused: video.paused,
      error: video.error === null ? null : { code: video.error.code, message: video.error.message },
      caption,
      nativeCue: cue,
      textTracks: video.textTracks === undefined ? null : video.textTracks.length,
      chosen: chosenNode === null ? null : (chosenNode.textContent ?? '').trim(),
      subsVisible: document.querySelector('#pl-subs')?.hidden === false,
    };
  });

const samples = [];
const hit = () =>
  samples.find(
    (entry) => entry.caption !== '' && (expect === '' || entry.caption.includes(expect)),
  );

let last = null;
let pass = 'play';
const runPass = async (milliseconds) => {
  const until = Date.now() + milliseconds;
  while (Date.now() < until) {
    last = await sample();
    if (last !== null) samples.push(last);
    // Stop as soon as the promise of the check is met: a cue painted inside the window.
    if (hit() !== undefined && last.currentTime > 6) return;
    await page.waitForTimeout(1000);
  }
};

await runPass(seconds * 1000);
// A translated cue is written after the player already started, so the first
// cue of the file can go by unpainted while the translator works. Rewinding to
// it is what a viewer does — and the download is still in flight, which is the
// claim this check makes.
if (hit() === undefined && (last?.currentTime ?? 0) > 8) {
  pass = 'rewind';
  await page.evaluate(() => {
    const video = document.querySelector('video');
    if (video !== null) video.currentTime = 1;
  });
  await page.waitForTimeout(500);
  await runPass(Math.max(15000, seconds * 500));
}

/**
 * How far the download was when the cue was painted. `percentDone < 1` is the whole point of
 * the check: a caption on a finished file is not the case this exists for.
 */
const downloading = await (async () => {
  const answer = playbacks.at(-1) ?? null;
  const pair =
    opened.at(-1) ??
    (answer === null ? null : { hash: answer.hash, token: answer.playerToken ?? '' });
  if (pair === null || typeof pair.hash !== 'string' || pair.hash === '') return null;
  const token = encodeURIComponent(pair.token ?? '');
  try {
    const response = await page.request.get(`${base}/player/api/torrents?token=${token}`);
    const body = await response.json();
    const torrent = (body.torrents ?? []).find((entry) => entry.hash === pair.hash);
    if (torrent === undefined) return null;
    return {
      hash: torrent.hash,
      name: torrent.name,
      percentDone: torrent.percentDone,
      files: (torrent.files ?? []).length,
    };
  } catch {
    return null;
  }
})();

const captions = samples.filter((entry) => entry.caption !== '');

if (keepOpen) {
  console.error('player left open; close the browser to finish');
} else {
  await browser.close();
}
const advanced = samples.length > 1 && last.currentTime - samples[0].currentTime > 1.5;
const matched =
  expect === '' ? captions.length > 0 : captions.some((e) => e.caption.includes(expect));
const verdict = {
  base,
  series,
  episode: code,
  expect,
  samples: samples.length,
  first: samples[0] ?? null,
  last,
  cues: [...new Set(captions.map((entry) => entry.caption))].slice(0, 5),
  chosen: [...new Set(samples.map((entry) => entry.chosen).filter((v) => v !== null))].slice(0, 3),
  advanced,
  pass,
  downloading,
  subtitle: playbacks.at(-1)?.subtitle ?? null,
  subtitleAnswers: subtitles.slice(0, 12),
};

console.log(JSON.stringify(verdict, null, 2));
if (last === null) die('the player never mounted a <video>');
if (last.readyState < 3) die(`video sat at readyState ${last.readyState} (needs >= 3)`);
if (!advanced)
  die(`currentTime did not advance (${samples[0]?.currentTime} → ${last.currentTime})`);
if (downloading === null) die('could not read the torrent the player is opening');
if (!(downloading.percentDone < 1)) {
  die(
    `the file finished downloading (percentDone=${downloading.percentDone}); not the case this checks`,
  );
}
if (!matched) {
  die(
    captions.length === 0
      ? 'no cue was painted within the window (no subtitle on screen while downloading)'
      : `no painted cue carried "${expect}" (saw ${JSON.stringify(verdict.cues)})`,
  );
}
console.log('SUBTITLES: PASS');
