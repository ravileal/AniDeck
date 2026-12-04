import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { stubApi } from './api-stub';
import { settle } from './screen';

/**
 * `/` — the resume card's meta line, measured where the bug is visible.
 *
 * The line holds the clock (`0:07 de 24:29`), the minutes left (`25 min restantes`) and the action.
 * The clock was the only flexible item on it, so at a 1280 viewport it absorbed the whole deficit:
 * with three entries the shelf gives the second and third cards 330 px, their text column 206 px for
 * a row that asks 269.8, and the clock collapsed from 75.8 px to 10.4 — the DOM still said
 * `0:07 de 24:29`, the paint said `0.` A truncated clock is not a shorter clock, it is a different
 * time, so the contract here is not "looks tidy": `scrollWidth` may never exceed `clientWidth` on
 * the clock, the neighbour may not overlap it, and the action may not sit past the card's clip.
 *
 * jsdom cannot see any of it (no layout), which is why this lives in Chromium. The fixture set is the
 * recorded library with three of its series put in progress: one entry would give a single 475 px
 * card that never had the defect — the shelf's 59/41 split is what makes the narrow card, and three
 * is the smallest shelf that has two of them.
 */

const FIXTURES = path.join(__dirname, 'fixtures');

const readFixture = <T>(name: string): T =>
  JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8')) as T;

interface EpisodeRow {
  id: number;
  seriesId: number;
  season: number;
  number: number;
  hasFile: boolean;
  watched: boolean;
  progress: { positionSeconds: number; durationSeconds: number } | null;
}

interface SeriesRow {
  id: number;
  titleRomaji: string;
  season: number;
  episodes?: EpisodeRow[];
}

/** The clock each card gets, so no assertion can pass by drawing the same string three times. */
const POSITIONS = [7.4, 620, 15.278];
const DURATION = 1469.098;

const series = readFixture<SeriesRow[]>('series.json');
const detail = readFixture<SeriesRow>('series-detail.json');
const baseEpisodes = detail.episodes ?? [];

/** The recorded series that are put in progress: the first three of the library list. */
const resumable = series.slice(0, POSITIONS.length);

const episodesFor = (seriesId: number, position: number): EpisodeRow[] => {
  // The rule the card follows: the *last episode that still has a file*. The recorded detail's last
  // episodes have no file, so putting progress there would be a card the strip must not draw.
  const withFile = baseEpisodes.filter((episode) => episode.hasFile);
  const resume = withFile[withFile.length - 1];
  return baseEpisodes.map((episode) => ({
    ...episode,
    id: seriesId * 100 + episode.number,
    seriesId,
    progress:
      resume !== undefined && episode.number === resume.number
        ? { positionSeconds: position, durationSeconds: DURATION, watched: false }
        : null,
  }));
};

/** The detail the screen reads for one of the three series, in the shape the api answers. */
const detailFor = (id: number): SeriesRow | null => {
  const index = resumable.findIndex((row) => row.id === id);
  if (index < 0) return null;
  const position = POSITIONS[index] ?? 0;
  return {
    ...detail,
    ...resumable[index],
    season: detail.season,
    airingStatus: 'RELEASING',
    episodes: episodesFor(id, position),
  } as SeriesRow;
};

/**
 * Answers the library list and the three details with progress.
 *
 * Registered *after* `stubApi`, because Playwright matches routes last-in-first-out: this stub wins
 * for the two paths it owns and `fallback` hands every other read to the recorded ones.
 */
async function stubResumable(page: Page): Promise<void> {
  await page.route('**/api/v1/series', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(
        series.map((row) =>
          resumable.some((entry) => entry.id === row.id) ? { ...row, season: detail.season } : row,
        ),
      ),
    });
  });

  await page.route(/.*\/api\/v1\/series\/\d+$/, async (route) => {
    const id = Number(/(\d+)$/.exec(new URL(route.request().url()).pathname)?.[1] ?? 0);
    const answer = detailFor(id);
    if (answer === null) return route.fallback();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(answer),
    });
  });
}

interface FootItem {
  text: string;
  left: number;
  right: number;
  width: number;
  clientWidth: number;
  scrollWidth: number;
}

interface FootBox {
  cardLeft: number;
  cardRight: number;
  clock: FootItem;
  remaining: FootItem | null;
  action: FootItem;
}

/**
 * Every resume card's meta line, read inside the page.
 *
 * A hidden branch contributes nothing to `scrollWidth`, so one measurement answers both questions:
 * whether the clock the reader sees is cut (`scrollWidth > clientWidth`) and which wording the
 * container query chose.
 */
const readFoots = (): FootBox[] => {
  const shown = (element: Element): boolean => getComputedStyle(element).display !== 'none';
  /**
   * The words actually painted: `display: none` keeps a branch in `textContent` but not in the
   * layout, and the two wordings of the clock would otherwise read as one string (`0:07 de 24:290:07`).
   */
  const painted = (element: Element): string =>
    [...element.querySelectorAll('span')]
      .filter((leaf) => leaf.children.length === 0 && shown(leaf))
      .map((leaf) => leaf.textContent ?? '')
      .join('');
  const item = (element: Element): FootItem => {
    const rect = element.getBoundingClientRect();
    return {
      text: element.querySelector('span') === null ? (element.textContent ?? '') : painted(element),
      left: Math.round(rect.left * 10) / 10,
      right: Math.round(rect.right * 10) / 10,
      width: Math.round(rect.width * 10) / 10,
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    };
  };

  return [...document.querySelectorAll('section[aria-label="Continuar assistindo"] li')].map(
    (li) => {
      const card = li.firstElementChild as HTMLElement;
      const body = card.lastElementChild as HTMLElement;
      const meter = body.lastElementChild as HTMLElement | null;
      /**
       * The meta line and its clock, by hook when the hook exists and by position when it does not.
       *
       * The positions are the mockup's, not an implementation detail: the line is the last row of the
       * meter block and the clock is its first item. The fallback is what makes this spec a measurement
       * of the bug rather than a measurement of a missing attribute — run against the code before the
       * fix, it must fail on `scrollWidth 75 / clientWidth 10`, which is the defect, and not on
       * `no foot`.
       */
      const foot =
        card.querySelector<HTMLElement>('[data-testid="continue-foot"]') ??
        (meter?.lastElementChild as HTMLElement | null);
      const clock =
        card.querySelector<HTMLElement>('[data-testid="continue-elapsed"]') ??
        (foot?.firstElementChild as HTMLElement | null);
      const action = foot?.lastElementChild as HTMLElement | null;
      if (foot === null || clock === null || action === null)
        throw new Error('resume card: no foot');

      const cardRect = card.getBoundingClientRect();
      const neighbour = foot.children[1] as HTMLElement | undefined;
      const remaining =
        neighbour === undefined || neighbour === action || !shown(neighbour)
          ? null
          : item(neighbour);

      return {
        cardLeft: Math.round(cardRect.left * 10) / 10,
        cardRight: Math.round(cardRect.right * 10) / 10,
        clock: item(clock),
        remaining,
        action: item(action),
      };
    },
  );
};

const FIXED_NOW = new Date('2026-12-04T15:00:00.000Z');

test.describe('continue watching: the meta line', () => {
  test.beforeEach(async ({ page }) => {
    await stubApi(page);
    await stubResumable(page);
    await page.clock.setFixedTime(FIXED_NOW);
    await page.goto('/');
    await page
      .locator('section[aria-label="Continuar assistindo"] li')
      .nth(POSITIONS.length - 1)
      .waitFor({ state: 'visible', timeout: 15_000 });
    await settle(page);
  });

  test('keeps the whole clock, the neighbour and the action on the line', async ({
    page,
  }, testInfo) => {
    const cards = await page.evaluate(readFoots);

    // The measurement, in the log: the numbers this contract is about, per card, per viewport.
    console.log(
      `${testInfo.project.name}: ` +
        cards
          .map(
            (card, index) =>
              `#${index} card=${String(
                Math.round(card.cardRight - card.cardLeft),
              )}px clock="${card.clock.text}" ${String(card.clock.width)}px ` +
              `(scroll ${String(card.clock.scrollWidth)} / client ${String(card.clock.clientWidth)}) ` +
              `left="${card.remaining?.text ?? '—'}"`,
          )
          .join(' | '),
    );

    expect(cards).toHaveLength(POSITIONS.length);

    const cut = cards
      .map((card, index) => ({
        index,
        clock: card.clock.text,
        scroll: card.clock.scrollWidth,
        client: card.clock.clientWidth,
      }))
      .filter((card) => card.scroll > card.client + 1);
    // The bug: `scrollWidth 75, clientWidth 10` and a paint of `0.` — the clock asked for room the
    // line did not have and was cut to the first glyph.
    expect(cut).toEqual([]);

    const cutLabel = cards
      .filter((card) => card.remaining !== null)
      .map((card) => ({
        text: card.remaining?.text,
        scroll: card.remaining?.scrollWidth,
        client: card.remaining?.clientWidth,
      }))
      .filter((card) => (card.scroll ?? 0) > (card.client ?? 0) + 1);
    // The neighbour may drop its tail by rule (`25 min`), never be cut mid-glyph by a squeeze.
    expect(cutLabel).toEqual([]);

    for (const [index, card] of cards.entries()) {
      // A clock is a clock: two digits at least, never the `0.` the squeeze left behind.
      expect(card.clock.width, `card #${String(index)} clock width`).toBeGreaterThan(20);
      expect(card.clock.text, `card #${String(index)} clock`).toMatch(
        /^\d{1,2}:\d{2}(:\d{2})?( de \d{1,2}:\d{2}(:\d{2})?)?$/,
      );

      // No overlap: on one row, each painted item starts after the previous one ends.
      const painted = [
        card.clock,
        ...(card.remaining === null ? [] : [card.remaining]),
        card.action,
      ];
      for (let position = 1; position < painted.length; position += 1) {
        const previous = painted[position - 1] as FootItem;
        const current = painted[position] as FootItem;
        expect(
          current.left - previous.right,
          `card #${String(index)}: ${previous.text} overlaps ${current.text}`,
        ).toBeGreaterThanOrEqual(0);
      }

      // The action stays inside the card: `flex-shrink: 0` on the clock must never push it past the
      // clip, which is the other way this row used to break.
      expect(card.action.right, `card #${String(index)} action past the card`).toBeLessThanOrEqual(
        card.cardRight - 0.5,
      );
      expect(
        card.clock.left,
        `card #${String(index)} clock before the card`,
      ).toBeGreaterThanOrEqual(card.cardLeft);
    }
  });
});
