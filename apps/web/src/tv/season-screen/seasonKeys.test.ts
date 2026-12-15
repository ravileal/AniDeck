import { describe, expect, it } from 'vitest';
import { seasonKeyAction } from './seasonKeys';
import type { SeasonKeyInput } from './seasonKeys';
import { TV_SEASON_STOP_ROWS } from './seasonStopMap';

/**
 * The season screen's capture-phase grammar. The one press it must *not* claim is the one made
 * inside the navigation: those items are buttons with their own listener, and a screen that
 * answered them too measured OK on «Biblioteca» opening the first poster instead of the shelf —
 * the same guard the shelf states with `shelfPressOf`.
 *
 * Operator's v8 defect 5 removed the «Adicionar» action from the cards: the wall no longer has an
 * in-place verb, so `→` at the end of a line stays the ring's own clamp.
 */

const base = (overrides: Partial<SeasonKeyInput> = {}): SeasonKeyInput => ({
  key: 'ArrowLeft',
  focused: { row: 2, index: 0 },
  gridRow: 2,
  hasRail: true,
  columnsOf: () => 3,
  ...overrides,
});

const navItem = (attribute: string): Element => {
  const nav = document.createElement('nav');
  nav.setAttribute(attribute, '');
  const item = document.createElement('button');
  item.textContent = 'Biblioteca';
  nav.appendChild(item);
  document.body.appendChild(nav);
  return item;
};

describe('seasonKeyAction and the navigation', () => {
  it('leaves every press made inside the rail or the top bar to the navigation', () => {
    for (const attribute of ['data-tv-rail', 'data-tv-topnav']) {
      const target = navItem(attribute);
      for (const key of ['Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Escape']) {
        expect(seasonKeyAction(base({ key, target }))).toBeNull();
      }
      target.parentElement?.remove();
    }
  });

  it('still hands the wall’s left edge over when the press is the wall’s', () => {
    expect(seasonKeyAction(base({ key: 'ArrowLeft' }))).toEqual({
      kind: 'rail',
      line: 0,
      from: 'wall',
    });
  });

  it('hands the line the wall left from, not always the first one', () => {
    expect(seasonKeyAction(base({ key: 'ArrowLeft', focused: { row: 2, index: 6 } }))).toEqual({
      kind: 'rail',
      line: 2,
      from: 'wall',
    });
    expect(seasonKeyAction(base({ key: 'ArrowLeft', focused: { row: 2, index: 1 } }))).toBeNull();
  });

  it('ignores a target that is not an element (a synthetic press)', () => {
    expect(seasonKeyAction(base({ key: 'ArrowLeft', target: null }))).toEqual({
      kind: 'rail',
      line: 0,
      from: 'wall',
    });
  });

  /*
   * Run anime-tracker-ui-v3: a barra passou a ser a linha acima do cabeçalho. No sheet antigo o
   * `↑` na linha das abas clampava e a barra era inalcançável pelo controle; agora o `↑` é a
   * entrega, o mesmo seam que a estante usa na primeira fileira.
   */
  it('↑ nas abas entrega o anel à barra, marcando a linha 0', () => {
    const tabs = TV_SEASON_STOP_ROWS.tabs;
    expect(seasonKeyAction(base({ key: 'ArrowUp', focused: { row: tabs, index: 1 } }))).toEqual({
      kind: 'rail',
      line: 0,
      from: 'tabs',
    });
  });

  it('↑ na parede continua sendo do anel (só a linha das abas entrega)', () => {
    for (const key of ['ArrowUp', 'ArrowDown']) {
      expect(seasonKeyAction(base({ key, focused: { row: 2, index: 3 } }))).toBeNull();
    }
  });

  it('↑ nas abas não entrega nada quando a tela não tem barra', () => {
    const tabs = TV_SEASON_STOP_ROWS.tabs;
    expect(
      seasonKeyAction(base({ key: 'ArrowUp', focused: { row: tabs, index: 0 }, hasRail: false })),
    ).toBeNull();
  });

  /*
   * Operator's v8 defect 5: with the «Adicionar» pill gone there is no action inside a tile, so the
   * right end of a line is not a seam any more — the ring clamps there, like every other wall.
   */
  it('→ no fim da linha não entra em verbo nenhum: a tecla é do anel', () => {
    for (const key of ['ArrowRight', 'Enter']) {
      expect(seasonKeyAction(base({ key, focused: { row: 2, index: 5 } }))).toBeNull();
    }
  });
});

/**
 * Run anime-tracker-ui-v6, defeito 6: as abas seguem o calendário na ordem que o operador pediu —
 * passada, atual, próxima. A abertura continua na atual (`seasonWindowFor`/`useSeasonRing`), o que
 * muda é a posição na linha: «passadas» é a primeira e «próxima» a última.
 */
describe('TV_SEASON_TAB_IDS — a ordem do calendário', () => {
  it('é passada → atual → próxima, exatamente', async () => {
    const { TV_SEASON_TAB_IDS } = await import('./seasonWindows');
    expect(TV_SEASON_TAB_IDS).toEqual(['past', 'current', 'next']);

    // As duas negativas que o pedido nomeia: atual não é a primeira, passada não é a última.
    expect(TV_SEASON_TAB_IDS[0]).not.toBe('current');
    expect(TV_SEASON_TAB_IDS[TV_SEASON_TAB_IDS.length - 1]).not.toBe('past');
  });
});
