import { expect, test } from '@playwright/test';
import { openRoute, prepare } from './harness';
import { SCREENS } from './screens';

/**
 * Items 2, 3 and 5 (run anideck-topmenu-busca, Frente B), measured in Chromium 1920x1080
 * against the recorded fixtures, the way the viewer moves: key `s` opens the field, typing
 * paints the answers, the back arrow («Voltar ao menu») closes the field with the term
 * standing, and «Biblioteca» is the way back to the library.
 *
 * Item 3: that pick used to be a no-op — the library section anchor does not exist under the
 * search wall and, already on `/tv`, the shell navigated nowhere.
 * Item 5: the way back must restore the page position the search took over — measured here as
 * the scrollport (`scrollTop`), the first heading's box and the remembered focused card, each
 * before entering the search and after arriving back at the library.
 */

interface ExitMeasurement {
  navBottom: number;
  firstHeadingTop: number | null;
  libraryHeadingTop: number | null;
  scrollTop: number | null;
  searchSection: boolean;
  librarySection: boolean;
  focusedCard: string | null;
}

const measure = async (page: import('@playwright/test').Page): Promise<ExitMeasurement> =>
  page.evaluate(() => {
    const nav = document.querySelector('.tv-topnav')?.getBoundingClientRect();
    const first = document.querySelector('.tv-home-heading')?.getBoundingClientRect();
    const lib = document
      .querySelector('#tv-section-library .tv-home-heading')
      ?.getBoundingClientRect();
    return {
      navBottom: nav?.bottom ?? -1,
      firstHeadingTop: first?.top ?? null,
      libraryHeadingTop: lib?.top ?? null,
      scrollTop: document.querySelector('.tv-shelf')?.scrollTop ?? null,
      searchSection: document.querySelector('#tv-section-search') !== null,
      librarySection: document.querySelector('#tv-section-library') !== null,
      focusedCard:
        document
          .querySelector('[data-tv-card][data-focused="true"]')
          ?.getAttribute('data-card-id') ?? null,
    };
  });

const log = (label: string, m: ExitMeasurement): void => {
  // eslint-disable-next-line no-console -- the measured numbers are the evidence for item 5
  console.log(`[search-exit] ${label}`, JSON.stringify(m));
};

const openSearch = async (page: import('@playwright/test').Page): Promise<void> => {
  await page.keyboard.press('s');
  await page.keyboard.type('ble');
  await page.getByRole('heading', { name: /Resultados para/ }).waitFor({ state: 'visible' });
  await page.waitForTimeout(500);
};

test('Biblioteca exits the search and preserves the pre-search page position (items 3+5)', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await prepare(page);
  await openRoute(page, SCREENS[0]!);
  await page.waitForTimeout(600);
  const before = await measure(page);
  log('before search', before);
  // ANTES: a entrada começa com o primeiro título inteiro abaixo do menu.
  expect(before.firstHeadingTop!).toBeGreaterThanOrEqual(before.navBottom);
  expect(before.librarySection).toBe(true);

  // DURANTE: a busca é a tela — nenhuma seção da biblioteca está pintada.
  await openSearch(page);
  const during = await measure(page);
  log('searching', during);
  expect(during.searchSection).toBe(true);
  expect(during.librarySection).toBe(false);

  // A seta fecha o campo com o termo de pé (o menu volta sobre a parede da busca) e
  // «Biblioteca» é o gesto de sair da busca direto para a biblioteca.
  await page.getByRole('button', { name: 'Voltar ao menu' }).click();
  await page.getByRole('button', { name: 'Biblioteca' }).click();
  await page.locator('#tv-section-library .tv-home-heading').waitFor({ state: 'visible' });
  await page.waitForTimeout(600);
  const after = await measure(page);
  log('after Biblioteca', after);

  // DEPOIS (item 3): a biblioteca é a tela outra vez; a busca saiu.
  expect(after.librarySection).toBe(true);
  expect(after.searchSection).toBe(false);
  // DEPOIS (item 5): a posição legítima é a de antes da busca — mesma rolagem, mesmos títulos.
  expect(after.scrollTop).toBe(before.scrollTop);
  expect(Math.abs(after.firstHeadingTop! - before.firstHeadingTop!)).toBeLessThanOrEqual(2);
  expect(Math.abs(after.libraryHeadingTop! - before.libraryHeadingTop!)).toBeLessThanOrEqual(2);
  expect(after.firstHeadingTop!).toBeGreaterThanOrEqual(after.navBottom);

  // ↓ do anel (que ficou na barra) devolve o cartão que a busca guardou.
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(
    (expected) =>
      document
        .querySelector('[data-tv-card][data-focused="true"]')
        ?.getAttribute('data-card-id') === expected,
    before.focusedCard,
  );
  const restored = await measure(page);
  log('after ArrowDown to the wall', restored);
  expect(restored.focusedCard).toBe(before.focusedCard);
});

test('only Backspace on an empty field returns to the menu, landing on Buscar (item 2)', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await prepare(page);
  await openRoute(page, SCREENS[0]!);
  await page.waitForTimeout(600);

  await openSearch(page);
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(() =>
    document
      .querySelector('[data-tv-card][data-focused="true"]')
      ?.getAttribute('data-card-id')
      ?.startsWith('search:'),
  );

  // ↑ na parede da busca NÃO volta ao menu: o caret volta ao campo, os itens seguem fora.
  await page.keyboard.press('ArrowUp');
  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'searchbox');
  expect(await page.getByRole('button', { name: 'Buscar' }).count()).toBe(0);

  // Backspace com termo apaga e não sai do campo.
  await page.keyboard.press('Backspace');
  expect(await page.locator('[data-tv-rail-search] input').inputValue()).toBe('bl');
  expect(await page.getByRole('button', { name: 'Buscar' }).count()).toBe(0);

  // Escape limpa (não fecha); o Backspace seguinte, sobre o vazio, volta ao menu com o anel
  // no item de busca.
  await page.keyboard.press('Escape');
  await page.waitForFunction(
    () =>
      (document.querySelector('[data-tv-rail-search] input') as HTMLInputElement | null)?.value ===
      '',
  );
  await page.keyboard.press('Backspace');
  await page.getByRole('button', { name: 'Buscar' }).waitFor({ state: 'visible' });
  const active = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
  expect(active).toBe('Buscar');
  expect(await page.locator('[data-tv-rail-search] input').count()).toBe(0);
});
