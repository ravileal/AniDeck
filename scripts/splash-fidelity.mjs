#!/usr/bin/env node
/**
 * Frame-by-frame fidelity of the TV splash against `design/source/splash.gif`.
 *
 * The operator's requirement is not "an entrance that looks nice": it is the supplied GIF. So the
 * splash is rendered at the GIF's own size (640x360, 10 fps, 30 frames) and compared with the
 * reference frame by frame, with the numbers printed instead of asserted by eye.
 *
 * How it stays deterministic: the page is opened with a paused fake clock (the splash's own timers
 * never fire) and every animation is seeked to `i * 100 ms` before the screenshot, so frame `i` is
 * the same pixels on every run and on every machine.
 *
 * What it prints, per frame: time, SSIM against the reference, the painted bounding box of both
 * sides and the mean absolute difference. It also names the worst frame, and writes the evidence
 * the run keeps: a contact sheet of all 30 pairs and a side-by-side of the five measured beats.
 *
 * `--shell` measures the other half of what the viewer sees: `webos/index.html`, the document that
 * holds the frame while the shell resolves the host. It is a separate document with its own copy of
 * the choreography, so it is proved on its own — the TV plays the shell first.
 *
 * Usage:
 *   node scripts/splash-fidelity.mjs                     # app, against a dev server on 5300
 *   BASE=http://localhost:5317 node scripts/splash-fidelity.mjs
 *   node scripts/splash-fidelity.mjs --shell             # webOS shell, opened from disk
 *   node scripts/splash-fidelity.mjs --no-evidence       # don't touch apps/web/src/tv/evidence
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.BASE ?? 'http://localhost:5300';
const GIF = path.join(ROOT, 'design/source/splash.gif');
const OUT_DIR = path.join(ROOT, 'apps/web/src/tv/evidence');
const TMP = path.join(process.env.TMPDIR ?? '/tmp', 'splash-fidelity');
const KEEP_EVIDENCE = !process.argv.includes('--no-evidence');
const SHELL = process.argv.includes('--shell');
/**
 * What to open. The app is a route on a dev server (the splash is the first paint of `/tv`); the
 * shell is the packaged document itself, opened from disk with an unreachable host so its probe
 * fails without ever leaving the frame within the three seconds this measures.
 */
const TARGET = SHELL
  ? `file://${path.join(ROOT, 'webos/index.html')}?server=http://127.0.0.1:1`
  : `${BASE}/tv`;
/** The shell's frame is `#splash`; the app's is `[data-tv-splash]`. */
const FRAME = SHELL ? '#splash' : '[data-tv-splash]';

const WIDTH = 640;
const HEIGHT = 360;
const FRAMES = 30;
const FRAME_MS = 100;

/** The five beats the manager measured off the GIF; the evidence pairs them. */
const BEATS = [0, 1100, 1500, 2100, 2900];

function extractReference() {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });
  const probe = spawnSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'stream=width,height,r_frame_rate,nb_frames',
      '-of',
      'json',
      GIF,
    ],
    { encoding: 'utf8' },
  );
  if (probe.status !== 0) throw new Error(`ffprobe failed: ${probe.stderr}`);
  const stream = JSON.parse(probe.stdout).streams[0];
  const ffmpeg = spawnSync(
    'ffmpeg',
    ['-v', 'error', '-i', GIF, '-fps_mode', 'passthrough', path.join(TMP, 'ref%02d.png')],
    { encoding: 'utf8' },
  );
  if (ffmpeg.status !== 0) throw new Error(`ffmpeg failed: ${ffmpeg.stderr}`);
  const frames = fs
    .readdirSync(TMP)
    .filter((name) => name.startsWith('ref') && name.endsWith('.png'))
    .sort();
  return {
    width: Number(stream.width),
    height: Number(stream.height),
    rate: String(stream.r_frame_rate),
    expected: Number(stream.nb_frames),
    frames: frames.map((name) => path.join(TMP, name)),
  };
}

/**
 * In-page comparison: both images are drawn on a canvas and measured there, so Node needs no image
 * decoder. SSIM uses an 11x11 uniform window (the classic implementation, without the Gaussian
 * weighting) over luminance, which is what the "did the movement land" question needs.
 */
async function compareInPage(page, pairs) {
  return page.evaluate(
    async ({ pairs, frames }) => {
      async function pixels(url) {
        const image = new Image();
        image.src = url;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, canvas.width, canvas.height);
      }

      const luminance = (data, width, height) => {
        const out = new Float32Array(width * height);
        for (let i = 0; i < width * height; i += 1) {
          out[i] = 0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2];
        }
        return out;
      };

      function ssim(a, b, width, height, window = 11) {
        const c1 = (0.01 * 255) ** 2;
        const c2 = (0.03 * 255) ** 2;
        const half = Math.floor(window / 2);
        let total = 0;
        let count = 0;
        for (let y = 0; y <= height - window; y += window) {
          for (let x = 0; x <= width - window; x += window) {
            let sumA = 0;
            let sumB = 0;
            let sumAA = 0;
            let sumBB = 0;
            let sumAB = 0;
            for (let j = 0; j < window; j += 1) {
              for (let i = 0; i < window; i += 1) {
                const index = (y + j + (x + i < half ? 0 : 0)) * width + (x + i);
                const va = a[index];
                const vb = b[index];
                sumA += va;
                sumB += vb;
                sumAA += va * va;
                sumBB += vb * vb;
                sumAB += va * vb;
              }
            }
            const n = window * window;
            const meanA = sumA / n;
            const meanB = sumB / n;
            const varA = sumAA / n - meanA * meanA;
            const varB = sumBB / n - meanB * meanB;
            const cov = sumAB / n - meanA * meanB;
            total +=
              ((2 * meanA * meanB + c1) * (2 * cov + c2)) /
              ((meanA ** 2 + meanB ** 2 + c1) * (varA + varB + c2));
            count += 1;
          }
        }
        return count === 0 ? 1 : total / count;
      }

      function bbox(values, width, height, threshold = 20) {
        let minX = width;
        let minY = height;
        let maxX = -1;
        let maxY = -1;
        for (let y = 0; y < height; y += 1) {
          for (let x = 0; x < width; x += 1) {
            if (values[y * width + x] > threshold) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        if (maxX < 0) return null;
        return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
      }

      const out = [];
      for (const pair of pairs) {
        const ref = await pixels(pair.reference);
        const mine = await pixels(pair.capture);
        const { width, height } = ref;
        const refL = luminance(ref.data, width, height);
        const mineL = luminance(mine.data, width, height);
        let absSum = 0;
        for (let i = 0; i < refL.length; i += 1) absSum += Math.abs(refL[i] - mineL[i]);
        out.push({
          index: pair.index,
          time: pair.time,
          ssim: ssim(refL, mineL, width, height),
          meanAbsDifference: absSum / refL.length,
          referenceBox: bbox(refL, width, height),
          capturedBox: bbox(mineL, width, height),
        });
      }
      void frames;
      return out;
    },
    { pairs, frames: FRAMES },
  );
}

async function main() {
  const reference = extractReference();
  if (reference.expected !== FRAMES) {
    process.stderr.write(
      `reference has ${String(reference.expected)} frames, expected ${String(FRAMES)}\n`,
    );
  }

  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: WIDTH, height: HEIGHT },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  // A paused clock keeps the splash mounted: its 3 s window is a timer, and timers do not advance.
  await page.clock.install({ time: new Date('2026-12-10T12:00:00Z') });
  await page.clock.pauseAt(new Date('2026-12-10T12:00:00Z'));
  // The splash needs no api: no data is the honest state for an opening frame.
  await page.goto(TARGET, { waitUntil: 'domcontentloaded' });
  await page.locator(FRAME).waitFor({ state: 'visible', timeout: 20_000 });
  /*
   * The reference's field is pure black (measured: every pixel outside the lockup is 0,0,0), while
   * the app paints the navy radial the webOS shell paints too — a contract of its own, pinned by
   * `TvShellPage.test.tsx`. For a frame comparison the field is therefore normalised to black, so
   * the numbers describe the choreography and not a known, deliberate colour difference.
   */
  await page.addStyleTag({ content: `${FRAME} { background: #000 !important; }` });

  const captures = [];
  for (let index = 0; index < FRAMES; index += 1) {
    const time = index * FRAME_MS;
    await page.evaluate((currentTime) => {
      for (const animation of document.getAnimations()) {
        animation.pause();
        animation.currentTime = currentTime;
      }
    }, time);
    const file = path.join(TMP, `mine${String(index + 1).padStart(2, '0')}.png`);
    await page.screenshot({ path: file });
    captures.push({ index, time, reference: reference.frames[index], capture: file });
  }

  const dataUrls = captures.map((pair) => {
    const toUrl = (file) => `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
    return {
      index: pair.index,
      time: pair.time,
      reference: toUrl(pair.reference),
      capture: toUrl(pair.capture),
    };
  });
  const results = await compareInPage(page, dataUrls);

  if (KEEP_EVIDENCE) {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const sheet = await page.evaluate(
      async ({ pairs, beats }) => {
        const load = async (url) => {
          const image = new Image();
          image.src = url;
          await image.decode();
          return image;
        };
        const scale = 0.5;
        const cell = { width: 640 * scale, height: 360 * scale };
        const gap = 6;
        const columns = 5;
        const sheetRows = Math.ceil(pairs.length / columns) * 2;
        const sheetCanvas = document.createElement('canvas');
        sheetCanvas.width = columns * cell.width + (columns + 1) * gap;
        sheetCanvas.height = sheetRows * cell.height + (sheetRows + 1) * gap;
        const sheetContext = sheetCanvas.getContext('2d');
        sheetContext.fillStyle = '#000';
        sheetContext.fillRect(0, 0, sheetCanvas.width, sheetCanvas.height);
        for (let i = 0; i < pairs.length; i += 1) {
          const column = i % columns;
          const row = Math.floor(i / columns) * 2;
          const x = gap + column * (cell.width + gap);
          const yRef = gap + row * (cell.height + gap);
          const yMine = yRef + cell.height + gap / 2;
          sheetContext.drawImage(await load(pairs[i].reference), x, yRef, cell.width, cell.height);
          sheetContext.drawImage(await load(pairs[i].capture), x, yMine, cell.width, cell.height);
        }
        const sideCanvas = document.createElement('canvas');
        sideCanvas.width = beats.length * (640 + gap) + gap;
        sideCanvas.height = 2 * 360 + 3 * gap;
        const sideContext = sideCanvas.getContext('2d');
        sideContext.fillStyle = '#000';
        sideContext.fillRect(0, 0, sideCanvas.width, sideCanvas.height);
        for (let i = 0; i < beats.length; i += 1) {
          const pair = pairs[beats[i]];
          const x = gap + i * (640 + gap);
          sideContext.drawImage(await load(pair.reference), x, gap, 640, 360);
          sideContext.drawImage(await load(pair.capture), x, gap * 2 + 360, 640, 360);
        }
        return {
          sheet: sheetCanvas.toDataURL('image/png'),
          side: sideCanvas.toDataURL('image/png'),
        };
      },
      { pairs: dataUrls, beats: BEATS.map((time) => dataUrls.findIndex((p) => p.time === time)) },
    );

    const prefix = SHELL ? 'splash-gif-shell' : 'splash-gif';
    for (const [name, url] of [
      [`${prefix}-contact.png`, sheet.sheet],
      [`${prefix}-side-by-side.png`, sheet.side],
    ]) {
      fs.writeFileSync(path.join(OUT_DIR, name), Buffer.from(url.split(',')[1], 'base64'));
    }
  }

  await browser.close();

  const worst = results.reduce((a, b) => (b.ssim < a.ssim ? b : a));
  process.stdout.write(`target ${SHELL ? 'webos/index.html (shell)' : `${BASE}/tv (app)`}\n`);
  process.stdout.write(
    `reference ${String(reference.width)}x${String(reference.height)} @ ${reference.rate} fps, ${String(reference.frames.length)} frames\n`,
  );
  process.stdout.write('frame   t(ms)   SSIM    mean|Δ|  reference box        captured box\n');
  for (const row of results) {
    const box = (b) =>
      b === null ? '—' : `${String(b.x)},${String(b.y)} ${String(b.w)}x${String(b.h)}`;
    process.stdout.write(
      `${String(row.index + 1).padStart(2, '0')}      ${String(row.time).padStart(5)}   ${row.ssim.toFixed(3)}   ${row.meanAbsDifference.toFixed(1).padStart(6)}   ${box(row.referenceBox).padEnd(20)} ${box(row.capturedBox)}\n`,
    );
  }
  const mean = results.reduce((sum, row) => sum + row.ssim, 0) / results.length;
  process.stdout.write(
    `mean SSIM ${mean.toFixed(3)}; worst frame f${String(worst.index + 1).padStart(2, '0')} at ${String(worst.time)} ms (SSIM ${worst.ssim.toFixed(3)})\n`,
  );
  if (KEEP_EVIDENCE)
    process.stdout.write(
      `evidence: ${path.relative(ROOT, OUT_DIR)}/splash-gif${SHELL ? '-shell' : ''}-{contact,side-by-side}.png\n`,
    );
}

await main();
