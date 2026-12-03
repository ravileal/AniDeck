import { test } from '@playwright/test';
import { prepare } from '../harness';
import { SCREENS } from '../screens';
import { ratchet } from './graph';
import type { Journey } from './graph';
import { openFresh, walk } from './harness';
import { pressWebOsBack, recordJourney } from './journey';
import type { StepInput } from './journey';

/**
 * Voltar: which key the TV uses, where it goes, and — the part that breaks in real life — what it
 * gives back.
 *
 * The key is not a guess. `tvActionFor` (`apps/web/src/tv/focus/keys.ts`) maps `Escape` **and**
 * `keyCode 461` (webOS' own back key, which arrives with no `key` at all) to `back`; Backspace is not
 * in the map at all, and the suite asserts that too, because a viewer who reads "voltar" as
 * "backspace" deserves an answer either way.
 *
 * The invariant has two halves, and both are measured at every depth:
 *
 * 1. **the route** — back leads to the screen the viewer came from;
 * 2. **the focus** — back restores the ring on the item the viewer left. The screens write that down
 *    in `tvFocusMemory` (sessionStorage, keyed `shelf` / `series:<id>`), and the shelf and the series
 *    screen read it back when their document is rebuilt. Two and three levels deep is where it
 *    usually falls apart, so the journey goes: shelf → series → player → series → shelf, checking the
 *    focused control at each return.
 */

test.use({ viewport: { width: 1920, height: 1080 } });

const tv = SCREENS[0]!;
const season = SCREENS[1]!;

const press =
  (key: string) =>
  async (page: Parameters<StepInput['run']>[0]): Promise<void> => {
    await page.keyboard.press(key);
  };

const walkTo = (keys: readonly string[]) => async (page: Parameters<StepInput['run']>[0]) => {
  await walk(page, keys as never);
};

test('voltar: rota de origem e foco de origem, três níveis abaixo', async ({ page }) => {
  test.setTimeout(300_000);
  await prepare(page);

  const journey: Journey = await recordJourney(
    page,
    'estante → série → player → série → estante',
    'a shelf card opened, the episode played, and each Voltar gave back the item it left',
    [
      {
        action: 'abre /tv',
        run: () => openFresh(page, tv),
        expectRoute: '/tv',
        expectFocus: 'recent:series:2',
      },
      {
        action: '→ ↓ ↓ (desce ao cartão da biblioteca)',
        run: walkTo(['ArrowRight', 'ArrowDown', 'ArrowDown']),
        expectRoute: '/tv',
        expectFocus: 'library:series:2',
      },
      {
        action: 'Enter (abre a série)',
        run: press('Enter'),
        expectRoute: '/tv/series/2',
        expectFocus: null,
      },
      {
        action: '↑ ↑ (sobe ao episódio)',
        run: walkTo(['ArrowUp', 'ArrowUp']),
        expectRoute: '/tv/series/2',
        expectFocus: '4:3',
      },
      {
        action: 'Enter (abre o player)',
        run: press('Enter'),
        expectRoute: '/tv/play',
        expectFocus: null,
      },
      {
        action: 'Escape (volta do player)',
        run: press('Escape'),
        expectRoute: '/tv/series/2',
        expectFocus: '4:3',
      },
      {
        action: '461 (volta da série, tecla do controle)',
        run: pressWebOsBack,
        expectRoute: '/tv',
        expectFocus: 'library:series:2',
      },
    ],
  );

  ratchet('back', { viewport: '1920x1080', journeys: [journey] });
});

test('voltar: a série volta à estante, e Backspace não é a tecla', async ({ page }) => {
  test.setTimeout(300_000);
  await prepare(page);

  const journey = await recordJourney(
    page,
    'série → estante',
    'one level: the card that opened the series comes back focused',
    [
      {
        action: 'abre /tv',
        run: () => openFresh(page, tv),
        expectRoute: '/tv',
        expectFocus: 'recent:series:2',
      },
      {
        action: '→ ↓ ↓ Enter (abre a série)',
        run: async (current) => {
          await walk(current, ['ArrowRight', 'ArrowDown', 'ArrowDown']);
          await current.keyboard.press('Enter');
        },
        expectRoute: '/tv/series/2',
        expectFocus: null,
      },
      {
        action: 'Backspace (não é a tecla de voltar da TV)',
        run: press('Backspace'),
        expectRoute: '/tv/series/2',
        expectFocus: '4:5',
      },
      {
        action: 'Escape (volta à estante)',
        run: press('Escape'),
        expectRoute: '/tv',
        expectFocus: 'library:series:2',
      },
    ],
  );

  ratchet('back-one-level', { viewport: '1920x1080', journeys: [journey] });
});

test('voltar: a prévia volta à estante', async ({ page }) => {
  test.setTimeout(300_000);
  await prepare(page);

  const journey = await recordJourney(
    page,
    'busca → prévia → estante',
    'the preview is opened from a search result; Voltar must give the result back',
    [
      {
        action: 'abre /tv',
        run: () => openFresh(page, tv),
        expectRoute: '/tv',
        expectFocus: 'recent:series:2',
      },
      {
        action: 's (campo de busca)',
        run: press('s'),
        expectRoute: '/tv',
        expectFocus: 'field',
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
      },
      {
        action: '↓ (entra nos resultados)',
        run: press('ArrowDown'),
        expectRoute: '/tv',
        expectFocus: 'search:*',
      },
      {
        action: 'Enter (abre a prévia do resultado)',
        run: press('Enter'),
        expectRoute: '/tv/anilist/113199',
        expectFocus: null,
      },
      {
        action: 'Escape (volta da prévia)',
        run: press('Escape'),
        expectRoute: '/tv',
        expectFocus: 'search:113199',
      },
    ],
  );

  ratchet('back-preview', { viewport: '1920x1080', journeys: [journey] });
});

test('voltar: lançamentos volta à estante', async ({ page }) => {
  test.setTimeout(300_000);
  await prepare(page);

  const journey = await recordJourney(
    page,
    'lançamentos → estante',
    'the season screen is a rail destination; Voltar returns to the shelf',
    [
      {
        action: 'abre /tv/season',
        run: () => openFresh(page, season),
        expectRoute: '/tv/season',
        expectFocus: 'season:195539',
      },
      {
        action: 'Escape (volta à estante)',
        run: press('Escape'),
        expectRoute: '/tv',
        expectFocus: null,
      },
    ],
  );

  ratchet('back-season', { viewport: '1920x1080', journeys: [journey] });
});
