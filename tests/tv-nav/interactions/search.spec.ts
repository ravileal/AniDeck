import { test } from '@playwright/test';
import { prepare } from '../harness';
import { SCREENS } from '../screens';
import { ratchet } from './graph';
import { openFresh, walk } from './harness';
import { recordJourney } from './journey';
import type { StepInput } from './journey';

/**
 * The rail's search, driven by the remote only.
 *
 * The path a viewer takes: the dedicated key `s` opens the rail and puts the caret in the field
 * (`useRailKeys`), typing is the field's (the ring ignores presses inside a text field), `↓` hands
 * the ring to the answers on the wall (`stage.takeRing`), and Voltar — `Escape` — is "limpar tudo":
 * the query, the answers, and the shelf back, with the caret returned to the field.
 *
 * The query is a title the recorded fixtures answer (`tests/visual/fixtures/metadata-search.json` is
 * a recording of AniList's answer to «tokyo»), so the result the ring lands on is the fixture's top
 * hit and the graph pins it by id. Where the focus comes back to after each Voltar is the part of
 * the journey worth reading: two `Escape`s leave the caret first in the field and then nowhere at
 * all, while the ring keeps painting the card the viewer had parked on.
 */

test.use({ viewport: { width: 1920, height: 1080 } });

const tv = SCREENS[0]!;

const press =
  (key: string) =>
  async (page: Parameters<StepInput['run']>[0]): Promise<void> => {
    await page.keyboard.press(key);
  };

/** The heading the wall paints above the answers, and how many cards it holds. */
const resultsNote = async (page: Parameters<StepInput['run']>[0]): Promise<string | null> =>
  page.evaluate(() => {
    const heading = document.querySelector('.tv-home-heading')?.textContent?.trim() ?? null;
    const cards = document.querySelectorAll('[data-card-id^="search:"]').length;
    return heading === null ? null : `${heading}: ${String(cards)} resultados`;
  });

const queryNote = async (page: Parameters<StepInput['run']>[0]): Promise<string | null> =>
  page.evaluate(() => {
    const input = document.querySelector('[data-tv-rail-search] input');
    const heading = document.querySelector('.tv-home-heading')?.textContent?.trim() ?? null;
    return input instanceof HTMLInputElement
      ? `campo="${input.value}" · parede=${heading ?? 'estante'}`
      : `campo fechado · parede=${heading ?? 'estante'}`;
  });

test('busca da rail: s abre o campo, ↓ entra nos resultados, Voltar devolve a estante', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await prepare(page);

  const journey = await recordJourney(
    page,
    's → digita → ↓ → Enter → Escape → Escape',
    'the rail search: the field, the answers on the wall, where the focus enters the list and where Voltar puts it back',
    [
      {
        action: 'abre /tv e estaciona na biblioteca',
        run: async (current) => {
          await openFresh(current, tv);
          await walk(current, ['ArrowRight', 'ArrowDown']);
        },
        expectRoute: '/tv',
        expectFocus: 'library:series:3',
      },
      {
        action: 's (abre a rail e o campo)',
        run: press('s'),
        expectRoute: '/tv',
        expectFocus: 'field',
        note: queryNote,
      },
      {
        action: 'digita "tokyo"',
        run: async (current) => {
          await current.keyboard.type('tokyo', { delay: 20 });
          /* The heading appears as soon as the query is two characters; the *answers* arrive after
             the debounce and the read, and they are what the next press walks. */
          await current.locator('[data-card-id^="search:"]').first().waitFor({ timeout: 10_000 });
        },
        expectRoute: '/tv',
        expectFocus: 'field',
        note: resultsNote,
      },
      {
        action: '↓ (entra na lista de resultados)',
        run: press('ArrowDown'),
        expectRoute: '/tv',
        expectFocus: 'search:*',
        note: resultsNote,
      },
      {
        action: 'Enter (abre a prévia do primeiro resultado)',
        run: press('Enter'),
        expectRoute: '/tv/anilist/113199',
        expectFocus: null,
      },
      {
        action: 'Escape (volta da prévia)',
        run: press('Escape'),
        expectRoute: '/tv',
        expectFocus: null,
        note: queryNote,
      },
    ],
  );

  ratchet('search', { viewport: '1920x1080', journeys: [journey] });
});

test('busca da rail: Voltar limpa a busca e devolve a estante', async ({ page }) => {
  test.setTimeout(300_000);
  await prepare(page);

  const journey = await recordJourney(
    page,
    's → digita → ↓ → Escape → Escape',
    'the two Voltars of a search: clear the query (the caret returns to the field), then close the rail (the ring must come back to the wall)',
    [
      {
        action: 'abre /tv e estaciona na biblioteca',
        run: async (current) => {
          await openFresh(current, tv);
          await walk(current, ['ArrowRight', 'ArrowDown']);
        },
        expectRoute: '/tv',
        expectFocus: 'library:series:3',
      },
      {
        action: 's → digita "tokyo" → ↓',
        run: async (current) => {
          await current.keyboard.press('s');
          await current.keyboard.type('tokyo', { delay: 20 });
          /* The heading appears as soon as the query is two characters; the *answers* arrive after
             the debounce and the read, and they are what the next press walks. */
          await current.locator('[data-card-id^="search:"]').first().waitFor({ timeout: 10_000 });
          await current.keyboard.press('ArrowDown');
        },
        expectRoute: '/tv',
        expectFocus: 'search:*',
        note: resultsNote,
      },
      {
        action: 'Escape (limpa a busca)',
        run: press('Escape'),
        expectRoute: '/tv',
        expectFocus: 'field',
        note: queryNote,
      },
      {
        action: 'Escape (fecha a rail)',
        run: press('Escape'),
        expectRoute: '/tv',
        expectFocus: 'library:series:3',
        note: queryNote,
      },
    ],
  );

  ratchet('search-back', { viewport: '1920x1080', journeys: [journey] });
});
