#!/usr/bin/env node
/*
 * Does the player actually play? (series → "Assistir" → video advances)
 *
 * Why a browser and not a unit test: the failure this exists for is invisible below the browser.
 * An HLS master that answers `200`, a `<video>` element that exists and `video.error === null` all
 * coexist with a stream that never decrypts a byte, and the only honest measurement is
 * `readyState` and a `currentTime` that moves.
 *
 * The check refuses to lie about its own hardware: a browser without a working `MediaSource` (the
 * `headless_shell` build Chrome for Testing ships) can never play HLS, and a run there would blame
 * the stack for the browser. It probes a bare `MediaSource` first and exits with that sentence.
 *
 *   node scripts/check-player-playback.mjs --base http://127.0.0.1:8481 --series 5
 *   CHROMIUM_PATH=/usr/bin/chromium node scripts/check-player-playback.mjs --base http://anime.localhost
 *
 * Flags: --series <id> (default 5), --episode <n> (1-based card index, default 1), --seconds <n>
 * (sampling gap, default 3), --headless 0 (headed, needs a display). Exit code 0 only when the
 * video reached `readyState >= 3` and `currentTime` advanced by more than 1.5 s.
 */
import { chromium } from '@playwright/test';

const flag = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? fallback : process.argv[at + 1];
};

const base = flag('base', 'http://127.0.0.1:8481').replace(/\/+$/, '');
const series = flag('series', '5');
const episode = Number(flag('episode', '1'));
const gapSeconds = Number(flag('seconds', '3'));
const headless = flag('headless', '1') !== '0';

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

/** Every `/player/hls/…` answer of the run, so a 401 names itself instead of hiding in the player. */
const hls = [];
page.on('response', (response) => {
  if (response.url().includes('/player/hls/')) {
    const url = response.url();
    hls.push({
      path: url.slice(url.indexOf('/player/hls/')).split('?')[0],
      status: response.status(),
    });
  }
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
const buttons = page.getByRole('button', { name: /Assistir/ });
await buttons.nth(episode - 1).click();
await page.waitForSelector('video', { timeout: 20000 });

const sample = () =>
  page.evaluate(() => {
    const video = document.querySelector('video');
    if (video === null) return null;
    return {
      readyState: video.readyState,
      currentTime: Number(video.currentTime.toFixed(2)),
      duration: Number.isFinite(video.duration) ? Number(video.duration.toFixed(2)) : null,
      paused: video.paused,
      error: video.error === null ? null : { code: video.error.code, message: video.error.message },
    };
  });

const first = await sample();
await page.waitForTimeout(gapSeconds * 1000);
const second = await sample();
await browser.close();

const failures = hls.filter((entry) => entry.status !== 200);
const advanced = first !== null && second !== null && second.currentTime - first.currentTime > 1.5;
const verdict = {
  base,
  series,
  first,
  second,
  advanced,
  hlsAnswers: hls.length,
  hlsFailures: failures.slice(0, 6),
};

console.log(JSON.stringify(verdict, null, 2));
if (second === null) die('the player never mounted a <video>');
if (second.readyState < 3) die(`video sat at readyState ${second.readyState} (needs >= 3)`);
if (!advanced) die(`currentTime did not advance (${first?.currentTime} → ${second.currentTime})`);
if (failures.length > 0) die(`${failures.length} HLS request(s) did not answer 200`);
console.log('PLAYBACK: PASS');
