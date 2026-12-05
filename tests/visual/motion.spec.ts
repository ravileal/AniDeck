import { expect, test } from '@playwright/test';
import type { Page, Route } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The web's motion, measured (T54, T85).
 *
 * Eleven animations ship on this surface and, until this spec, none of them had proof that it
 * moves: the Vitest suites read the stylesheet and assert that a class carries `animation: <name>`,
 * which is a claim about a *declaration*, and the one Playwright spec that looked at the preparing
 * ring stopped at its computed name and iteration count. A selector that misses its element, a
 * keyframe whose only property the shorthand does not name, an animation cancelled by a later rule
 * — all three read green in jsdom and paint nothing here.
 *
 * So every test below measures the same four things, in the same order:
 *
 * 1. **What the cascade says.** `getComputedStyle` gives the resolved `animation-name`,
 *    `animation-duration` and `animation-iteration-count` — resolved, so a shorthand that this
 *    browser cannot parse shows up as `none` instead of passing on the source text.
 * 2. **What the browser runs.** `document.getAnimations()` returns the `CSSAnimation` objects the
 *    engine actually started; its `getComputedTiming()` carries the same three numbers as the
 *    cascade did, and `pseudoElement` proves *which* box the animation lives on.
 * 3. **That it moves.** A `requestAnimationFrame` recorder samples the computed `transform` and
 *    `opacity` of the animated box frame by frame. Rotations are compared as angles (the matrix is
 *    unreadable by eye), entries and exits as opacity/scale/translate — a static element repeats the
 *    same number on every frame and fails the distinct-values count.
 * 4. **That `prefers-reduced-motion: reduce` turns the motion off without deleting the mark.**
 *    Emulated through `Emulation.setEmulatedMedia` (the CDP call Playwright's `emulateMedia` wraps)
 *    and asserted on a second page: `animation-name: none`, and the element still has a box, still
 *    paints its gradient, still carries its text.
 *
 * The preparing ring is the one that already produced a false bug report, and the reason is the
 * lesson this file is built around: `.episode-preparing` is the *wrapper*, and the animation lives
 * on its `::before`. `getComputedStyle(wrapper)` answers `animation: none` there and reads like a
 * regression, so every read below names its pseudo-element explicitly instead of reading whatever
 * box the selector happens to return.
 *
 * The api is stubbed from the recorded fixtures, as every visual spec does: the DELETE is held for
 * a few hundred milliseconds on purpose, because a ring that marks a write in flight can only be
 * measured while the write is in flight, and the removal notice only exists after the write is
 * confirmed and the season has been re-read.
 */

const FIXTURES = path.join(__dirname, 'fixtures');
const detail = JSON.parse(
  fs.readFileSync(path.join(FIXTURES, 'series-detail.json'), 'utf8'),
) as Record<string, unknown> & { id: number; season: number };

const json = (route: Route, body: unknown): Promise<void> =>
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

/** One episode row, in the shape the api serves. */
function row(number: number, overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 900 + number,
    seriesId: detail.id,
    season: detail.season,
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

/**
 * Four rows carry every animation this file measures: one with a file (the delete flow draws the
 * ring, the notice, the row exit and the card exit), one whose download the api says is
 * `preparing`, and a proved-transfer pair — one the client reports as downloading (the dot orbits)
 * and one it reports with no rate (the dot stands still).
 */
const EPISODES: Record<string, unknown>[] = [
  row(1, {
    hasFile: true,
    status: 'imported',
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
      state: 'queued',
      infoHash: null,
      phase: 'preparing',
      prepareError: null,
      lastError: null,
    },
  }),
  row(3, {
    status: 'downloading',
    download: {
      queueItemId: 'q-3',
      state: 'downloading',
      infoHash: 'aaa',
      phase: 'downloading',
      prepareError: null,
      lastError: null,
    },
  }),
  row(4, {
    status: 'downloading',
    download: {
      queueItemId: 'q-4',
      state: 'downloading',
      infoHash: 'bbb',
      phase: 'downloading',
      prepareError: null,
      lastError: null,
    },
  }),
];

/** The two shares the ring test keys on: `42` moves, `61` stands still. */
const MOVING_RING = '.episode-download[data-download-progress="42"]';
const STALLED_RING = '.episode-download[data-download-progress="61"]';

/** One queue row for one episode, in the shape the stream serves. */
function queueItem(id: string, number: number, infoHash: string): Record<string, unknown> {
  return {
    id,
    series: { id: detail.id, title: 'Tokyo' },
    releaseId: null,
    season: detail.season,
    episodes: [number],
    state: 'downloading',
    attempts: 0,
    lastError: null,
    createdAt: '2026-12-04T14:00:00.000Z',
    updatedAt: '2026-12-04T14:00:00.000Z',
    source: {
      indexer: 'nyaa',
      title: `x S04E0${String(number)}`,
      pageUrl: null,
      infoHash,
      size: 1,
      category: null,
    },
    timeline: [],
    files: [],
    translation: null,
  };
}

/** One client sample: `rateDownload` is the only difference between moving and stalled. */
function torrent(infoHash: string, percent: number, rateDownload: number): Record<string, unknown> {
  return {
    infoHash,
    name: 'x',
    percent,
    rateDownload,
    rateUpload: 0,
    etaSeconds: rateDownload > 0 ? 30 : null,
    status: 4,
    leftBytes: 800,
    totalBytes: 1400,
    downloadedBytes: 600,
    downloadDir: '/downloads',
    error: 0,
    errorString: '',
  };
}

/**
 * The stream the screen reads its transfers from: the two rows of the proved pair, their client
 * samples, and the hub marked live. `sampledAt` is *now* because a sample older than a minute is
 * stale, and a stale one is not a proof.
 */
function queueStream(): string {
  const now = new Date().toISOString();
  return (
    'retry: 60000\n\n' +
    'event: ready\ndata: {}\n\n' +
    'event: hub\ndata: {"state":"live"}\n\n' +
    `event: queue\ndata: ${JSON.stringify({
      revision: 1,
      generatedAt: now,
      count: 2,
      items: [queueItem('q-3', 3, 'aaa'), queueItem('q-4', 4, 'bbb')],
    })}\n\n` +
    `event: progress\ndata: ${JSON.stringify({
      topic: 'download.progress',
      seq: 1,
      receivedAt: now,
      payload: {
        source: 'hub',
        sampledAt: now,
        count: 2,
        torrents: [torrent('aaa', 42.4, 2_000_000), torrent('bbb', 60.6, 0)],
      },
    })}\n\n`
  );
}

/** What the stub has answered so far, and how slowly it answers. */
interface StubState {
  /** The file of E01 is gone: the season read, the playback and the removal proof all agree. */
  fileDeleted: boolean;
  /** How long the `DELETE …/file` stays in flight — the window the ring can be measured in. */
  fileDeleteMs: number;
  /** How long the series `DELETE` stays in flight — the window the card exit is measured in. */
  seriesDeleteMs: number;
}

/** The api, answered from the fixture: a removal that the screen can prove finished. */
async function installStub(page: Page, state: StubState): Promise<void> {
  const season = (): Record<string, unknown> => ({
    ...detail,
    episodes: EPISODES.map((episode) =>
      state.fileDeleted && episode['number'] === 1
        ? { ...episode, hasFile: false, file: null, status: 'ready', download: null }
        : episode,
    ),
  });

  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    return url.hostname === 'localhost' ? route.continue() : route.abort();
  });

  await page.route('**/api/v1/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    if (pathname === '/api/v1/queue/stream') {
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        headers: { 'cache-control': 'no-cache' },
        body: queueStream(),
      });
    }
    if (pathname === `/api/v1/series/${String(detail.id)}` && method === 'DELETE') {
      await new Promise((resolve) => setTimeout(resolve, state.seriesDeleteMs));
      return route.fulfill({ status: 204, body: '' });
    }
    if (pathname === `/api/v1/series/${String(detail.id)}`) return json(route, season());
    if (pathname === '/api/v1/series') return json(route, []);
    if (pathname === '/api/v1/queue') return json(route, []);
    if (pathname === '/api/v1/queue/swaps') return json(route, []);
    if (pathname === '/api/v1/queue/files') return json(route, []);
    if (/\/file$/.test(pathname) && method === 'DELETE') {
      await new Promise((resolve) => setTimeout(resolve, state.fileDeleteMs));
      state.fileDeleted = true;
      return route.fulfill({ status: 204, body: '' });
    }
    const playback = /^\/api\/v1\/episodes\/(\d+)\/playback$/.exec(pathname);
    if (playback !== null) {
      const id = Number(playback[1]);
      // The proof the screen waits for: a deleted file's player session is gone too.
      if (state.fileDeleted && id === 901) {
        return json(route, { ...playable, enabled: false, mode: 'none' });
      }
      return json(route, playable);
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

/** The default window: a DELETE slow enough to watch, for both the file and the series. */
function stubState(): StubState {
  return { fileDeleted: false, fileDeleteMs: 900, seriesDeleteMs: 900 };
}

async function openSeries(page: Page, state: StubState): Promise<void> {
  await installStub(page, state);
  await page.goto(`/series/${String(detail.id)}`);
  await expect(page.locator('table.ui-data-table tbody tr').first()).toBeVisible();
  // The preparing row is the screen's own "the reads have landed" anchor: its play control only
  // exists after the playback answer, so waiting for it settles every row this spec measures.
  await expect(page.locator('.episode-preparing').first()).toBeVisible();
}

/**
 * Turns the viewer's motion preference on through CDP, before the page paints.
 *
 * `Emulation.setEmulatedMedia` is the switch itself; `page.emulateMedia` is a wrapper over it, and
 * the assertion below is what proves the emulation reached the page's `matchMedia` rather than only
 * the protocol.
 */
async function reduceMotion(page: Page): Promise<void> {
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  const applied = await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  expect(applied, 'CDP should make the page report prefers-reduced-motion: reduce').toBe(true);
}

/** One frame of one animated box, as the compositor had it when the frame was painted. */
interface Frame {
  /** ms since the recorder started. */
  t: number;
  opacity: number;
  /** Rotation in degrees, for the two spinning rings; `null` without a transform. */
  angle: number | null;
  /** The matrix's scale factor (`a`), for the card's shrink; `null` without a transform. */
  scale: number | null;
  /** The matrix's vertical offset (`f`), for the notice's 8px slide; `null` without a transform. */
  translate: number | null;
  name: string;
  duration: string;
  iterations: string;
  playState: string;
  /** The painted gradient, so a ring measured under reduced motion needs no second query. */
  background: string;
  width: number;
  height: number;
  /** How many `CSSAnimation`s the engine had on this exact box in this frame. */
  animations: number;
}

/** The frames a measurement waits for: ~233 ms at 60 Hz, past the end of a 180/220 ms entry. */
const FRAMES = 14;

type RecorderWindow = Window & {
  __motion?: Record<string, { frames: Frame[] }>;
};

/**
 * Samples one box on every frame, from now until 14 frames exist or 8 s pass.
 *
 * The recorder is installed *before* the action that creates the box, so the first frame it sees is
 * the animation's first painted frame. A box that never appears leaves `frames` empty, which the
 * `waitForFrames` call reports as the failure it is instead of silently measuring nothing.
 */
async function startRecorder(
  page: Page,
  key: string,
  selector: string,
  pseudo: string | null,
): Promise<void> {
  await page.evaluate(
    ({ name, target, pseudoElement }) => {
      const scope = window as unknown as RecorderWindow;
      scope.__motion = scope.__motion ?? {};
      const recorder: { frames: Frame[] } = { frames: [] };
      scope.__motion[name] = recorder;
      const started = performance.now();
      const sample = (): void => {
        const element = document.querySelector(target);
        if (element !== null) {
          const style = getComputedStyle(element, pseudoElement);
          const matrix = style.transform === 'none' ? null : new DOMMatrixReadOnly(style.transform);
          recorder.frames.push({
            t: Math.round(performance.now() - started),
            opacity: Number(style.opacity),
            angle:
              matrix === null ? null : Math.round((Math.atan2(matrix.b, matrix.a) * 180) / Math.PI),
            scale: matrix === null ? null : Number(matrix.a.toFixed(4)),
            translate: matrix === null ? null : Number(matrix.f.toFixed(2)),
            name: style.animationName,
            duration: style.animationDuration,
            iterations: style.animationIterationCount,
            playState: style.animationPlayState,
            background: style.backgroundImage,
            width: element.getBoundingClientRect().width,
            height: element.getBoundingClientRect().height,
            animations: (
              document.getAnimations() as unknown as {
                effect: { target: Element | null; pseudoElement: string | null } | null;
              }[]
            ).filter(
              (animation) =>
                animation.effect?.target === element &&
                (animation.effect.pseudoElement ?? null) === pseudoElement,
            ).length,
          });
          if (recorder.frames.length >= 14) return;
        }
        if (performance.now() - started < 8000) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    },
    { name: key, target: selector, pseudoElement: pseudo },
  );
}

/** Waits until the recorder has `count` frames, and returns them. */
async function framesOf(page: Page, key: string, count: number): Promise<Frame[]> {
  await page.waitForFunction(
    ({ name, wanted }) => {
      const scope = window as unknown as RecorderWindow;
      return (scope.__motion?.[name]?.frames.length ?? 0) >= wanted;
    },
    { name: key, wanted: count },
    { timeout: 20_000 },
  );
  return page.evaluate((name) => {
    const scope = window as unknown as RecorderWindow;
    return scope.__motion?.[name]?.frames ?? [];
  }, key);
}

/** The three declared numbers, resolved by the cascade, plus the animation the engine started. */
interface AnimationFacts {
  name: string;
  duration: string;
  iterations: string;
  playState: string;
  background: string;
  transform: string;
  /** How many `CSSAnimation`s target this exact box (element or pseudo-element). */
  count: number;
  /** The same three numbers as `getComputedTiming()` reports them, for the engine's own view. */
  timing: { durationMs: number; iterations: string; fill: string } | null;
  box: { width: number; height: number };
}

interface CssAnimation {
  playState: AnimationPlayState;
  effect: {
    target: Element | null;
    pseudoElement: string | null;
    getComputedTiming: () => { duration?: number; iterations?: number; fill?: string };
  } | null;
}

async function factsOf(
  page: Page,
  selector: string,
  pseudo: string | null,
): Promise<AnimationFacts> {
  return page.evaluate(
    ({ target, pseudoElement }) => {
      const element = document.querySelector(target);
      if (element === null) throw new Error(`no element matches ${target}`);
      const style = getComputedStyle(element, pseudoElement);
      const animations = (document.getAnimations() as unknown as CssAnimation[]).filter(
        (animation) =>
          animation.effect?.target === element &&
          (animation.effect.pseudoElement ?? null) === pseudoElement,
      );
      const timing = animations[0]?.effect?.getComputedTiming() ?? null;
      const iterations = timing?.iterations ?? null;
      const rect = element.getBoundingClientRect();
      return {
        name: style.animationName,
        duration: style.animationDuration,
        iterations: style.animationIterationCount,
        playState: style.animationPlayState,
        background: style.backgroundImage,
        transform: style.transform,
        count: animations.length,
        timing:
          timing === null
            ? null
            : {
                durationMs: Number(timing.duration ?? 0),
                iterations:
                  iterations === null || !Number.isFinite(iterations)
                    ? 'infinite'
                    : String(iterations),
                fill: timing.fill ?? 'none',
              },
        box: { width: rect.width, height: rect.height },
      };
    },
    { target: selector, pseudoElement: pseudo },
  );
}

/** The painted box of a pseudo-element, as the cascade resolved it (a dot proves it is drawn). */
interface PseudoFacts {
  content: string;
  width: number;
  height: number;
  background: string;
}

async function pseudoFacts(page: Page, selector: string): Promise<PseudoFacts> {
  return page.evaluate((target) => {
    const element = document.querySelector(target);
    if (element === null) throw new Error(`no element matches ${target}`);
    const style = getComputedStyle(element, '::after');
    return {
      content: style.content,
      width: Number.parseFloat(style.width),
      height: Number.parseFloat(style.height),
      background: style.backgroundColor,
    };
  }, selector);
}

/** The three numbers the contract fixes, with the literal measurement in every failure message. */
function expectDeclared(
  facts: AnimationFacts,
  declared: { name: string; duration: string; iterations: string },
  where: string,
): void {
  expect(facts.name, `animation-name on ${where} — measured ${JSON.stringify(facts)}`).toBe(
    declared.name,
  );
  expect(facts.duration, `animation-duration on ${where}`).toBe(declared.duration);
  expect(facts.iterations, `animation-iteration-count on ${where}`).toBe(declared.iterations);
  expect(facts.count, `CSSAnimation objects targeting ${where}`).toBe(1);
  expect(facts.playState, `animation-play-state on ${where}`).toBe('running');
  expect(facts.timing?.durationMs, `getComputedTiming().duration on ${where}`).toBe(
    milliseconds(declared.duration),
  );
  expect(facts.timing?.iterations, `getComputedTiming().iterations on ${where}`).toBe(
    declared.iterations,
  );
}

/**
 * How far the box turned across the samples, in degrees.
 *
 * Adjacent angles, with the 359°→0° step counted as the 1° it is. A still box sums 0; a 900 ms
 * turn sampled at 60 Hz sums ~90° over the 233 ms the recorder watches.
 */
function turned(frames: Frame[]): number {
  let total = 0;
  for (let index = 1; index < frames.length; index += 1) {
    const before = frames[index - 1]?.angle;
    const after = frames[index]?.angle;
    if (before === null || before === undefined || after === null || after === undefined) continue;
    const step = Math.abs(after - before);
    total += Math.min(step, 360 - step);
  }
  return total;
}

/** `0.9s` → 900: the CSS string the cascade reports, in the unit `getComputedTiming()` uses. */
function milliseconds(duration: string): number {
  const value = Number.parseFloat(duration);
  return duration.trim().endsWith('ms') ? value : Math.round(value * 1000);
}

/** The distinct values of one numeric property, ignoring frames where it was absent. */
function distinct(frames: Frame[], pick: (frame: Frame) => number | null): number[] {
  const values = frames.map((frame) => pick(frame)).filter((value) => value !== null);
  return [...new Set(values as number[])];
}

/** Deletes E01's file the way the row asks for it: arm, then confirm. */
async function removeEpisodeFile(page: Page): Promise<void> {
  await page.locator('button[aria-label^="Excluir o arquivo de E01"]').click();
  await page.locator('button[aria-label^="Confirmar a exclusão"]').click();
}

const RING = '.episode-verb-ring';
const PREPARING = '.episode-preparing';
const TOAST = '[data-removal-toast]';
const LEAVING_ROW = "table.ui-data-table tbody tr:has([data-removal='true'])";
const LEAVING_CARD = ".series-card-wrap[data-removing='true']";

test.describe('the web motion contract', () => {
  test('the unlink ring turns while the file is being deleted', async ({ page }) => {
    // A long unlink, so the ring is measurable for the whole recording and then some: the window
    // belongs to the test, not to the product.
    const state = { ...stubState(), fileDeleteMs: 2000 };
    await openSeries(page, state);
    await startRecorder(page, 'ring', RING, null);
    await removeEpisodeFile(page);

    const frames = await framesOf(page, 'ring', FRAMES);
    const turning = frames.filter((frame) => frame.name === 'episode-verb-spin');
    expect(turning.length, `frames on the animated ring — ${JSON.stringify(frames)}`).toBe(
      frames.length,
    );
    expect(distinct(frames, (frame) => frame.angle).length, 'distinct rotations').toBeGreaterThan(
      2,
    );
    expect(turned(frames), `degrees turned across ${String(frames.length)} frames`).toBeGreaterThan(
      20,
    );
    expect(frames[0]?.duration).toBe('0.9s');
    expect(frames[0]?.iterations).toBe('infinite');

    // The same box, after the recorder stopped: the animation is still running (infinite).
    const facts = await factsOf(page, RING, null);
    expectDeclared(
      facts,
      { name: 'episode-verb-spin', duration: '0.9s', iterations: 'infinite' },
      RING,
    );
    expect(facts.background, 'the ring is a painted conic-gradient, not an empty span').toContain(
      'conic-gradient',
    );
    expect(facts.box.width, 'the ring has a box').toBeGreaterThan(8);
    expect(facts.box.height, 'the ring has a box').toBeGreaterThan(8);

    // The write settles and the notice opens: the measurement window is over, and the page is not
    // torn down with a DELETE still in flight.
    await expect(page.locator(TOAST)).toBeVisible({ timeout: 10_000 });
  });

  test('the preparing ring turns on the wrapper pseudo-element, not on the button', async ({
    page,
  }) => {
    await openSeries(page, stubState());
    await expect(page.locator(PREPARING).first()).toBeVisible();

    // The trap: the button (and the wrapper's own style) carry no animation at all.
    const wrapperOwn = await factsOf(page, PREPARING, null);
    expect(wrapperOwn.name, 'the wrapper itself carries no animation').toBe('none');

    await startRecorder(page, 'preparing', PREPARING, '::before');
    const frames = await framesOf(page, 'preparing', FRAMES);
    expect(distinct(frames, (frame) => frame.angle).length, 'distinct rotations').toBeGreaterThan(
      2,
    );
    expect(turned(frames), `degrees turned across ${String(frames.length)} frames`).toBeGreaterThan(
      20,
    );

    const ring = await factsOf(page, PREPARING, '::before');
    expectDeclared(
      ring,
      { name: 'episode-preparing-spin', duration: '0.9s', iterations: 'infinite' },
      `${PREPARING}::before`,
    );
    expect(ring.background, 'the ring keeps its gradient while it turns').toContain(
      'conic-gradient',
    );
    expect(ring.box.width, 'the wrapper (and therefore the ring) has a box').toBeGreaterThan(8);
    await expect(page.locator(PREPARING).first()).toHaveAttribute('data-play-preparing', 'true');
  });

  /**
   * The download ring's motion (order 4 of `docs/queue-ui-orders.md`) — it moves while the bytes do,
   * and only then.
   *
   * A slow torrent changes the arc by a fraction of a degree between two client samples, so with
   * four transfers running the row looked frozen. The arc stays the meter; an accent dot on the
   * track is the sign of life, and it may turn only while the client proves a rate. Both halves are
   * measured here, on one page, from one stylesheet: the moving dot turns (angles differ frame to
   * frame) and the stalled one paints the same dot and never changes a transform.
   */
  test('the download dot orbits a moving transfer and stands still on a stalled one', async ({
    page,
  }) => {
    await openSeries(page, stubState());
    await expect(page.locator(MOVING_RING)).toBeVisible();
    await expect(page.locator(STALLED_RING)).toBeVisible();

    // The arc is the button's own background, and it never turns: the motion lives on its `::after`.
    const arc = await factsOf(page, MOVING_RING, null);
    expect(arc.name, 'the button (the arc) carries no animation of its own').toBe('none');
    expect(arc.transform, 'the arc is never rotated — its angle is the percentage').toBe('none');
    expect(arc.background, 'the arc is still the meter').toContain('conic-gradient');
    expect(await page.locator(MOVING_RING).getAttribute('data-moving')).toBe('true');
    await expect(page.locator(MOVING_RING)).toHaveText('42%');

    const dot = await pseudoFacts(page, MOVING_RING);
    expect(dot.content, 'the dot is painted on every proven share').toBe('""');
    expect(dot.width, 'the dot has a painted box').toBeGreaterThan(2);
    expect(dot.height, 'the dot has a painted box').toBeGreaterThan(2);

    await startRecorder(page, 'orbit', MOVING_RING, '::after');
    const frames = await framesOf(page, 'orbit', FRAMES);
    expect(frames.length).toBe(FRAMES);
    for (const frame of frames) {
      expect(frame.name, `animation-name on the moving dot — ${JSON.stringify(frame)}`).toBe(
        'episode-download-orbit',
      );
      expect(frame.duration, 'the orbit runs at 1.4 s').toBe('1.4s');
      expect(frame.iterations, 'the orbit never stops').toBe('infinite');
      expect(frame.animations, 'exactly one CSSAnimation on the dot').toBe(1);
    }
    expect(
      distinct(frames, (frame) => frame.angle).length,
      'distinct rotations of the moving dot',
    ).toBeGreaterThan(2);
    expect(turned(frames), `degrees turned across ${String(frames.length)} frames`).toBeGreaterThan(
      20,
    );

    // The same stylesheet, the stalled row: the dot is there, painted, and perfectly still.
    expect(await page.locator(STALLED_RING).getAttribute('data-moving')).toBeNull();
    const stillDot = await pseudoFacts(page, STALLED_RING);
    expect(stillDot.content, 'a stalled transfer still paints its dot').toBe('""');
    expect(stillDot.width, 'the stalled dot has the same painted box').toBe(dot.width);

    await startRecorder(page, 'still', STALLED_RING, '::after');
    const still = await framesOf(page, 'still', FRAMES);
    expect(still.length).toBe(FRAMES);
    for (const frame of still) {
      expect(frame.name, 'the stalled dot carries no animation').toBe('none');
      expect(frame.animations, 'no CSSAnimation runs on the stalled dot').toBe(0);
      expect(frame.angle, 'the stalled dot is never rotated').toBeNull();
    }
    // No transform change between frames, in any of the three forms recorded.
    expect(distinct(still, (frame) => frame.angle).length, 'transform changes while stalled').toBe(
      0,
    );
    expect(distinct(still, (frame) => frame.scale).length, 'scale changes while stalled').toBe(0);
    expect(
      distinct(still, (frame) => frame.translate).length,
      'translate changes while stalled',
    ).toBe(0);

    // And the arc it stands on is still drawn, with the share it had.
    const stalledArc = await factsOf(page, STALLED_RING, null);
    expect(stalledArc.name, 'the stalled button carries no animation either').toBe('none');
    expect(stalledArc.background, 'the stalled arc is still painted').toContain('conic-gradient');
    await expect(page.locator(STALLED_RING)).toHaveText('61%');
  });

  test('the removal notice slides and fades in', async ({ page }) => {
    await openSeries(page, stubState());
    await startRecorder(page, 'toast', TOAST, null);
    await removeEpisodeFile(page);

    const frames = await framesOf(page, 'toast', FRAMES);
    expect(frames[0]?.name, 'the notice carries the entry animation from its first frame').toBe(
      'removal-toast-in',
    );
    expect(frames[0]?.duration).toBe('0.18s');
    expect(frames[0]?.iterations).toBe('1');

    const opacities = frames.map((frame) => frame.opacity);
    expect(Math.max(...opacities), 'the notice reaches full opacity').toBeGreaterThan(0.9);
    expect(Math.min(...opacities), 'the notice starts transparent').toBeLessThan(0.5);
    expect(distinct(frames, (frame) => frame.opacity).length, 'distinct opacities').toBeGreaterThan(
      2,
    );
    // The 8px lift: the matrix offset is the transform, so a fade-only entry fails here.
    expect(
      distinct(frames, (frame) => frame.translate).length,
      'distinct translateY',
    ).toBeGreaterThan(1);
    expect(
      Math.max(...distinct(frames, (frame) => Math.abs(frame.translate ?? 0))),
    ).toBeGreaterThan(2);

    const settled = await factsOf(page, TOAST, null);
    expectDeclared(
      settled,
      { name: 'removal-toast-in', duration: '0.18s', iterations: '1' },
      TOAST,
    );
    expect(settled.timing?.fill, 'the notice keeps its end state').toBe('both');
    expect(
      Number(await page.locator(TOAST).evaluate((node) => getComputedStyle(node).opacity)),
    ).toBeGreaterThan(0.99);
  });

  test('the removed row fades out in place', async ({ page }) => {
    await openSeries(page, stubState());
    await startRecorder(page, 'row', LEAVING_ROW, null);
    await removeEpisodeFile(page);

    const frames = await framesOf(page, 'row', FRAMES);
    expect(frames[0]?.name, 'the row carries the exit animation from its first frame').toBe(
      'removal-row-leave',
    );
    expect(frames[0]?.duration).toBe('0.22s');
    expect(frames[0]?.iterations).toBe('1');

    const opacities = frames.map((frame) => frame.opacity);
    expect(Math.max(...opacities), 'the row starts opaque').toBeGreaterThan(0.9);
    expect(Math.min(...opacities), 'the row reaches transparent').toBeLessThan(0.5);
    expect(distinct(frames, (frame) => frame.opacity).length, 'distinct opacities').toBeGreaterThan(
      2,
    );

    // Held at its end state while the notice is up: the row keeps its place and its words.
    const leaving = page.locator(LEAVING_ROW);
    await expect(leaving).toHaveCount(1);
    await expect
      .poll(async () => Number(await leaving.evaluate((node) => getComputedStyle(node).opacity)), {
        timeout: 4000,
      })
      .toBeLessThan(0.02);
    const held = await factsOf(page, LEAVING_ROW, null);
    expect(held.name).toBe('removal-row-leave');
    expect(held.timing?.fill, 'the row holds the faded state the animation ends on').toBe('both');
    expect(
      held.box.height,
      'the row keeps its box so the table columns do not collapse',
    ).toBeGreaterThan(8);
    expect((await leaving.innerText()).length, 'the row keeps its text').toBeGreaterThan(0);
    // The notice that keeps the row's place is on screen, so the write is over before teardown.
    await expect(page.locator(TOAST)).toBeVisible({ timeout: 10_000 });
  });

  test('the removed series card fades and shrinks', async ({ page }) => {
    const state = stubState();
    state.seriesDeleteMs = 900;
    await openSeries(page, state);
    await startRecorder(page, 'card', LEAVING_CARD, null);
    await page.locator('[data-remove-series]').click();

    const frames = await framesOf(page, 'card', FRAMES);
    expect(frames[0]?.name, 'the card carries the exit animation from its first frame').toBe(
      'removal-card-leave',
    );
    expect(frames[0]?.duration).toBe('0.22s');
    expect(frames[0]?.iterations).toBe('1');

    const opacities = frames.map((frame) => frame.opacity);
    expect(Math.max(...opacities), 'the card starts opaque').toBeGreaterThan(0.9);
    expect(Math.min(...opacities), 'the card reaches transparent').toBeLessThan(0.5);
    const scales = distinct(frames, (frame) => frame.scale);
    expect(scales.length, 'distinct scales').toBeGreaterThan(2);
    expect(Math.max(...scales), 'the card starts at its own size').toBeGreaterThan(0.999);
    expect(Math.min(...scales), 'the card ends smaller than it started').toBeLessThan(0.985);

    const settled = await factsOf(page, LEAVING_CARD, null);
    expectDeclared(
      settled,
      { name: 'removal-card-leave', duration: '0.22s', iterations: '1' },
      LEAVING_CARD,
    );
    expect(settled.timing?.fill, 'the card holds the faded state until the route changes').toBe(
      'both',
    );

    // The held state once the 220 ms have run: invisible, and 3 % smaller than it was.
    const card = page.locator(LEAVING_CARD);
    await expect
      .poll(async () => Number(await card.evaluate((node) => getComputedStyle(node).opacity)), {
        timeout: 4000,
      })
      .toBeLessThan(0.02);
    const heldScale = await card.evaluate(
      (node) => new DOMMatrixReadOnly(getComputedStyle(node).transform).a,
    );
    expect(heldScale, 'the end of the keyframe, measured on the held matrix').toBeCloseTo(0.97, 3);

    // And then the screen leaves: the card is gone because the route changed, never by a blink.
    await page.waitForURL((url) => url.pathname === '/', { timeout: 8000 });
    await expect(page.locator(LEAVING_CARD)).toHaveCount(0);
  });

  test('reduced motion stops the two rings but keeps both gradients', async ({ page }) => {
    await reduceMotion(page);
    const state = stubState();
    await openSeries(page, state);
    await startRecorder(page, 'ring', RING, null);
    await expect(page.locator(PREPARING).first()).toBeVisible();

    // The preparing ring: no animation, the arc still drawn.
    const preparing = await factsOf(page, PREPARING, '::before');
    expect(preparing.name, 'the preparing ring under reduced motion').toBe('none');
    expect(preparing.count, 'no CSSAnimation runs on the preparing pseudo-element').toBe(0);
    expect(preparing.background).toContain('conic-gradient');
    expect(preparing.box.width).toBeGreaterThan(8);
    const glyph = await page
      .locator(PREPARING)
      .first()
      .locator('svg')
      .evaluate((node) => node.getBoundingClientRect().width);
    expect(glyph, 'the play glyph is still painted').toBeGreaterThan(0);

    // The unlink ring: the same treatment, measured while the DELETE is in flight. The whole proof
    // rides in the frames — the box is gone as soon as the write settles, so nothing is read later.
    await removeEpisodeFile(page);
    const frames = await framesOf(page, 'ring', 3);
    for (const frame of frames) {
      expect(frame.name, 'the unlink ring under reduced motion').toBe('none');
      expect(frame.angle, 'no rotation is applied to a still ring').toBeNull();
      expect(frame.animations, 'no CSSAnimation runs on the unlink ring').toBe(0);
      expect(frame.background, 'the arc is still a conic-gradient').toContain('conic-gradient');
      expect(frame.width, 'the ring is still drawn').toBeGreaterThan(8);
    }
    expect(frames.length, 'the ring was measurable while the DELETE ran').toBeGreaterThan(2);
    // Same teardown rule as the animated case: the write settles before the page goes away.
    await expect(page.locator(TOAST)).toBeVisible({ timeout: 10_000 });
  });

  test('reduced motion keeps the download dot painted and still', async ({ page }) => {
    await reduceMotion(page);
    await openSeries(page, stubState());
    await expect(page.locator(MOVING_RING)).toBeVisible();

    // The arc is untouched by the preference: it is the percentage, not an animation.
    const arc = await factsOf(page, MOVING_RING, null);
    expect(arc.name, 'the arc carries no animation to stop').toBe('none');
    expect(arc.background, 'the arc is still painted under reduced motion').toContain(
      'conic-gradient',
    );

    // The dot is still there — the mark does not vanish — and it does not turn.
    const dot = await pseudoFacts(page, MOVING_RING);
    expect(dot.content, 'the dot is still painted').toBe('""');
    expect(dot.width, 'the dot keeps its box').toBeGreaterThan(2);

    await startRecorder(page, 'still', MOVING_RING, '::after');
    const frames = await framesOf(page, 'still', 3);
    expect(frames.length, 'the dot was measurable').toBeGreaterThan(2);
    for (const frame of frames) {
      expect(frame.name, 'the dot under reduced motion').toBe('none');
      expect(frame.animations, 'no CSSAnimation runs on the dot').toBe(0);
      expect(frame.angle, 'no rotation is applied to a still dot').toBeNull();
    }
    // The switch itself is untouched: only the motion is gone.
    await expect(page.locator(MOVING_RING)).toHaveAttribute('data-moving', 'true');
  });

  test('reduced motion keeps the notice, the row and the card on screen', async ({ page }) => {
    await reduceMotion(page);
    const state = stubState();
    state.seriesDeleteMs = 900;
    await openSeries(page, state);
    await removeEpisodeFile(page);

    // The notice: no entry animation, fully opaque from its first paint, still has its words.
    await expect(page.locator(TOAST)).toBeVisible();
    const toast = await factsOf(page, TOAST, null);
    expect(toast.name, 'the notice under reduced motion').toBe('none');
    expect(toast.count).toBe(0);
    expect(
      Number(await page.locator(TOAST).evaluate((node) => getComputedStyle(node).opacity)),
    ).toBe(1);
    expect(toast.box.width).toBeGreaterThan(100);

    // The row: no fade, but dimmed rather than gone, and its text is still there.
    const leaving = page.locator(LEAVING_ROW);
    await expect(leaving).toHaveCount(1);
    const rowFacts = await factsOf(page, LEAVING_ROW, null);
    expect(rowFacts.name, 'the row under reduced motion').toBe('none');
    expect(Number(await leaving.evaluate((node) => getComputedStyle(node).opacity))).toBe(0.35);
    expect(rowFacts.box.height).toBeGreaterThan(8);
    expect((await leaving.innerText()).length).toBeGreaterThan(0);

    // The card: the same rule, on the other surface, in its own page.
    const cardPage = await page.context().newPage();
    await reduceMotion(cardPage);
    await openSeries(cardPage, { ...stubState(), seriesDeleteMs: 900 });
    await cardPage.locator('[data-remove-series]').click();
    await expect(cardPage.locator(LEAVING_CARD)).toHaveCount(1);
    const card = await factsOf(cardPage, LEAVING_CARD, null);
    expect(card.name, 'the card under reduced motion').toBe('none');
    expect(card.count).toBe(0);
    expect(
      Number(
        await cardPage.locator(LEAVING_CARD).evaluate((node) => getComputedStyle(node).opacity),
      ),
    ).toBe(0.35);
    expect(card.box.width).toBeGreaterThan(100);
    // Let the held write finish and the screen navigate before closing: a page torn down with the
    // DELETE still in flight releases it to the network, which is how a stub grows a hole.
    await cardPage.waitForURL((url) => url.pathname === '/', { timeout: 8000 });
    await cardPage.close();
  });
});
