import { describe, expect, it } from 'vitest';
import { seasonKeyAction } from './seasonKeys';
import type { SeasonKeyInput } from './seasonKeys';
import { TV_SEASON_STOP_ROWS } from './seasonStopMap';

/**
 * The season screen's capture-phase grammar. The one press it must *not* claim is the one made
 * inside the rail: those items are buttons with their own listener (`railKeys`), and a screen that
 * answered them too measured OK on «Biblioteca» opening the first poster instead of the shelf —
 * the same guard the shelf states with `shelfPressOf`.
 */

const base = (overrides: Partial<SeasonKeyInput> = {}): SeasonKeyInput => ({
  key: 'ArrowLeft',
  addIndex: null,
  focused: { row: 2, index: 0 },
  gridRow: 2,
  tileCount: 6,
  hasRail: true,
  canAdd: () => true,
  columnsOf: () => 3,
  ...overrides,
});

const railItem = (): Element => {
  const rail = document.createElement('aside');
  rail.setAttribute('data-tv-rail', '');
  const item = document.createElement('button');
  item.textContent = 'Biblioteca';
  rail.appendChild(item);
  document.body.appendChild(rail);
  return item;
};

describe('seasonKeyAction and the rail', () => {
  it('leaves every press made inside the rail to the rail', () => {
    const target = railItem();
    for (const key of ['Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Escape']) {
      expect(seasonKeyAction(base({ key, target }))).toBeNull();
    }
    target.parentElement?.remove();
  });

  it('still hands the wall’s left edge over when the press is the wall’s', () => {
    expect(seasonKeyAction(base({ key: 'ArrowLeft' }))).toEqual({
      kind: 'rail',
      line: 0,
      from: 'wall',
    });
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

  it('trata uma tecla feita dentro da barra como da barra, não do anel', () => {
    const bar = document.createElement('nav');
    bar.setAttribute('data-tv-topnav', '');
    const item = document.createElement('button');
    item.textContent = 'Biblioteca';
    bar.appendChild(item);
    document.body.appendChild(bar);

    for (const key of ['Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Escape']) {
      expect(seasonKeyAction(base({ key, target: item }))).toBeNull();
    }

    bar.remove();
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
