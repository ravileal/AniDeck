import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactElement } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TvTopNav } from './components/TvTopNav';
import { TvSearchProvider } from './tvSearch';
import { TvStageProvider } from './tvStageProvider';
import { useTvStage } from './tvStage';

/**
 * The top bar as the operator's remote drives it (run anime-tracker-ui-v6, defects 3 and 9-visual).
 *
 * Two facts are pinned here, both measured as **states**, not as pixels:
 *
 * - the bar paints **one** item at a time. «Where the ring is» (the filled block) and «where I am»
 *   (the accent marker under the word) must never sit on two different items: while the ring walks
 *   the bar, the marker of the previous stop goes away with the focus;
 * - OK/clique activates the item **under the ring**, never the one the ring left. A press made inside
 *   the bar is the bar's: it may not leak to the wall behind it (the shelf's own `Enter` listener is
 *   how the previous stop kept opening its card).
 *
 * Each case measures ANTES / DURANTE / DEPOIS with a positive and a negative assertion: what must be
 * selected and what must not.
 */

const navCss = (): string => {
  const path = ['src/tv/tvNav.css', 'apps/web/src/tv/tvNav.css']
    .map((candidate) => resolve(process.cwd(), candidate))
    .find((candidate) => existsSync(candidate));
  return path === undefined ? '' : readFileSync(path, 'utf8');
};

/** The declarations of a rule whose selector list contains `needle`, comments stripped. */
const blockOf = (source: string, needle: string): string => {
  const index = source.indexOf(needle);
  if (index < 0) return '';
  const open = source.indexOf('{', index);
  const close = source.indexOf('}', open);
  if (open < 0 || close < 0) return '';
  return source.slice(open + 1, close).replace(/\/\*[\s\S]*?\*\//g, '');
};

/** The wall the bar hands the ring over from, plus the card it hands it back to. */
function Wall(): ReactElement {
  const stage = useTvStage();
  return (
    <div>
      <button type="button" data-testid="wall-handover" onClick={() => stage.enterRail(0)}>
        parede
      </button>
      <div data-tv-card data-card-id="wall:1" data-focused="true" tabIndex={-1} />
    </div>
  );
}

function LocationProbe(): ReactElement {
  const location = useLocation();
  return <span data-testid="loc">{location.pathname}</span>;
}

const renderBar = (route: string, onPick: (id: string) => void = () => undefined): void => {
  render(
    <MemoryRouter initialEntries={[route]}>
      <TvStageProvider>
        <TvSearchProvider>
          <TvTopNav onPick={onPick} />
          <Wall />
          <LocationProbe />
        </TvSearchProvider>
      </TvStageProvider>
    </MemoryRouter>,
  );
};

const item = (id: string): HTMLElement =>
  document.querySelector(`[data-tv-topnav-item][data-item-id="${id}"]`) as HTMLElement;

/** How many bar items the DOM paints as the current screen; the ring is read from the focus. */
const paintedCurrent = (): number =>
  document.querySelectorAll('[data-tv-topnav-item][data-current="true"]').length;

const location = (): string => screen.getByTestId('loc').textContent ?? '';

/** The wall hands the ring over and the bar lands on the destination of the route. */
const enterBar = (): void => {
  fireEvent.click(screen.getByTestId('wall-handover'));
};

afterEach(cleanup);

describe('the bar owns one painted item at a time (defect 3)', () => {
  it('entering from the wall lands on the destination of the route, not on the first item', () => {
    renderBar('/season');
    enterBar();

    // POSITIVO: the ring lands on «Lançamentos», the screen the viewer is already on.
    expect(document.activeElement).toBe(item('season'));
    // NEGATIVO: it does not fall back to the first item of the bar.
    expect(document.activeElement).not.toBe(item('library'));
  });

  it('entering from the wall on /tv lands on «Biblioteca»', () => {
    renderBar('/');
    enterBar();

    expect(document.activeElement).toBe(item('library'));
    expect(document.activeElement).not.toBe(item('season'));
  });

  it('moves the block of light and drops the marker of the item it left', () => {
    renderBar('/');
    enterBar();

    // ANTES: one item is both the ring and the screen — one paint, no ambiguity.
    expect(document.activeElement).toBe(item('library'));
    expect(item('library').getAttribute('data-current')).toBe('true');
    expect(paintedCurrent()).toBe(1);

    // DURANTE: the ring moves to «Lançamentos»; the old stop must lose its marker with the focus.
    fireEvent.keyDown(item('library'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(item('season'));
    expect(item('library').getAttribute('data-current')).toBe('false');
    expect(item('season').getAttribute('data-current')).toBe('false');
    // NEGATIVO: no second item is painted as selected while the ring is elsewhere.
    expect(paintedCurrent()).toBe(0);

    // DEPOIS: coming back restores the marker on the one item that carries the ring.
    fireEvent.keyDown(item('season'), { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(item('library'));
    expect(item('library').getAttribute('data-current')).toBe('true');
    expect(paintedCurrent()).toBe(1);

    // A second cycle: the residual paint of the first one is gone, not hidden by state.
    fireEvent.keyDown(item('library'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(item('season'));
    expect(paintedCurrent()).toBe(0);
    fireEvent.keyDown(item('season'), { key: 'ArrowLeft' });
    expect(paintedCurrent()).toBe(1);
  });

  it('gives the marker back when the ring leaves the bar for the wall', () => {
    renderBar('/');
    enterBar();

    fireEvent.keyDown(item('library'), { key: 'ArrowRight' });
    expect(paintedCurrent()).toBe(0);

    // DEPOIS: ↓ hands the ring back to the wall; the bar is no longer focused, so the screen marker
    // returns — otherwise «where I am» would die with the focus.
    fireEvent.keyDown(item('season'), { key: 'ArrowDown' });
    expect(document.activeElement).not.toBe(item('season'));
    expect(document.activeElement?.getAttribute('data-card-id')).toBe('wall:1');
    expect(item('library').getAttribute('data-current')).toBe('true');
    expect(paintedCurrent()).toBe(1);
  });
});

describe('OK activates the item under the ring (defect 3)', () => {
  it('opens the destination of the focused item and never the one it left', () => {
    const onPick = vi.fn();
    renderBar('/', onPick);
    enterBar();

    fireEvent.keyDown(item('library'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(item('season'));

    /*
     * The wall behind the bar listens for its own `Enter` on `window` (the shelf's key listener):
     * a press the bar answers must never reach it, or OK on «Lançamentos» opens the card the ring
     * was on before — the exact defect the operator reported.
     */
    const leaked = vi.fn();
    window.addEventListener('keydown', leaked);
    fireEvent.keyDown(item('season'), { key: 'Enter' });
    window.removeEventListener('keydown', leaked);

    expect(leaked).not.toHaveBeenCalled();
    // POSITIVO: the destination of the item under the ring.
    expect(location()).toBe('/season');
    // NEGATIVO: the item the ring left was not activated.
    expect(onPick).not.toHaveBeenCalled();
  });

  it('activates «Biblioteca» after walking back to it from «Lançamentos»', () => {
    const onPick = vi.fn();
    renderBar('/season', onPick);
    enterBar();

    fireEvent.keyDown(item('season'), { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(item('library'));

    fireEvent.keyDown(item('library'), { key: 'Enter' });

    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith('library');
  });
});

describe('the field’s arrow gives the ring back to the menu (defect 6)', () => {
  const openFieldWithKey = async (): Promise<void> => {
    fireEvent.keyDown(window, { key: 's' });
    await waitFor(() => expect(document.querySelector('[data-tv-topnav-field]')).not.toBeNull());
  };

  it('lands on «Buscar» when the field was opened with `s` (S54, item 2)', async () => {
    renderBar('/');
    await openFieldWithKey();

    // DURANTE: the field holds the caret; no item of the bar is painted.
    expect(document.activeElement?.getAttribute('role')).toBe('searchbox');
    expect(paintedCurrent()).toBe(0);

    // DEPOIS: the arrow closes the box and the ring goes to «Buscar» — back from the search
    // lands where the viewer was searching (operator, run anideck-topmenu-busca), whichever
    // key opened the field. Supersedes the v7 landing on the route's destination.
    fireEvent.click(document.querySelector('.tv-rail-search-back') as HTMLElement);
    await waitFor(() => expect(document.activeElement).toBe(item('search')));
    expect(document.querySelector('[data-tv-topnav-field]')).toBeNull();
    // NEGATIVO: «Biblioteca» is not the landing any more.
    expect(document.activeElement).not.toBe(item('library'));
  });

  it('lands on «Buscar» when that is the item the viewer pressed', async () => {
    renderBar('/');
    enterBar();
    fireEvent.keyDown(item('library'), { key: 'ArrowRight' });
    fireEvent.keyDown(item('season'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(item('search'));
    fireEvent.keyDown(item('search'), { key: 'Enter' });
    await waitFor(() => expect(document.querySelector('[data-tv-topnav-field]')).not.toBeNull());

    fireEvent.click(document.querySelector('.tv-rail-search-back') as HTMLElement);
    await waitFor(() => expect(document.activeElement).toBe(item('search')));
    // NEGATIVO: the ring does not fall back to the first item of the bar.
    expect(document.activeElement).not.toBe(item('library'));
  });
});

describe('the centred group is a floating glass pill (Frente B)', () => {
  it('paints the container translucent with blur, a thin border and a floating shadow', () => {
    /* The glass is the group rule (`.tv-topnav-items`); the search row wears its own pills (S66).
       The layout rule of the same selector comes first in the sheet, so anchor on the border. */
    const pill =
      /\.tv-topnav-items \{[^}]*border: 1px solid rgb\(255 255 255 \/ 16%\);[^}]*\}/.exec(
        navCss(),
      )?.[0];

    expect(pill).not.toBeUndefined();
    // POSITIVO: glass translúcido sobre a arte — blur, alpha no fundo, borda fina e sombra.
    expect(pill).toContain('backdrop-filter:');
    expect(pill).toContain('blur(');
    expect(pill).toMatch(/background:\s*rgb\([^)]*\/\s*[0-9]/);
    expect(pill).toMatch(/border:\s*1px solid/);
    expect(pill).toContain('border-radius: 999px');
    expect(pill).toContain('box-shadow:');

    // NEGATIVO: a barra em si segue transparente — nenhum faixa atrás da pill (S52).
    const bar = blockOf(navCss(), '.tv-topnav {');
    expect(bar).toContain('background: transparent');
    expect(bar).not.toContain('backdrop-filter');
  });

  it('marks the current screen with colored letters and gradient underline, without a white pill', () => {
    const current = blockOf(navCss(), ".tv-topnav-item[data-current='true']");
    const label = blockOf(navCss(), ".tv-topnav-item[data-current='true'] .tv-topnav-label");
    const icon = blockOf(navCss(), ".tv-topnav-item[data-current='true'] .tv-topnav-icon");
    const underline = blockOf(navCss(), ".tv-topnav-item[data-current='true']::after");
    const focus = blockOf(navCss(), '.tv-topnav-item:focus-visible');

    // POSITIVO: item atual sem pill branca; destaque por letras/ícone coloridos e underline.
    expect(current).toContain('background: transparent');
    expect(current).toContain('box-shadow: none');
    expect(label).toContain('var(--tv-brand-grad)');
    expect(icon).toContain('var(--tv-brand-from)');
    expect(underline).toContain('var(--tv-brand-grad)');
    expect(underline).toContain('content:');
    // NEGATIVO: atual não vira bloco sólido do foco — foco continua distinto.
    expect(current).not.toContain('background: var(--text)');
    expect(focus).toContain('background: var(--text)');
  });

  it('wears neutral glass pills on the search row — back pill outside, field without gradient (S66)', () => {
    const field = blockOf(navCss(), '.tv-topnav-field');
    const inner = blockOf(navCss(), '.tv-topnav-field .tv-rail-search-field');
    const back = blockOf(navCss(), '.tv-rail-search-back');

    // POSITIVO: o invólucro é só layout (sem pele de pill); quem veste o glass são as cápsulas.
    expect(field).not.toContain('backdrop-filter:');
    expect(field).not.toContain('border-radius: 999px');
    // S66 supersedes the S63 gradient field: the capsule is dark translucent with a NEUTRAL
    // border — no brand-gradient anywhere in the field rule (pinned in TvShellPage too).
    expect(inner).toMatch(/border:\s*1px solid rgb\(255 255 255 \/ 16%\)/);
    expect(inner).toMatch(/background:\s*rgb\(255 255 255 \/ 12%\)/);
    expect(inner).not.toContain('var(--tv-brand-cyan)');
    expect(inner).not.toContain('linear-gradient(90deg');
    // NEGATIVO: o campo não é mais o gradiente da marca em borda nenhuma camada.
    expect(inner).not.toContain('border-box');
    // A seta é pill própria à esquerda do campo, com o mesmo vidro esbranquiçado.
    expect(back).toContain('border-radius: 999px');
    expect(back).toMatch(/background:\s*rgb\(255 255 255 \/ 12%\)/);
    expect(back).toMatch(/border:\s*1px solid/);
  });

  it('keeps the wordmark outside the pill and follows the current screen through the ring states', () => {
    renderBar('/season');

    const pill = document.querySelector('.tv-topnav-items') as HTMLElement;
    expect(pill.contains(item('library'))).toBe(true);
    expect(pill.contains(item('season'))).toBe(true);
    expect(pill.contains(item('search'))).toBe(true);
    // NEGATIVO: o logo fica fora da pill, à esquerda — a pill é só o grupo central.
    expect(pill.querySelector('.tv-topnav-brand')).toBeNull();

    // ANTES: a rota marca «Lançamentos» uma única vez (a pill de destaque mora aí).
    expect(item('season').getAttribute('data-current')).toBe('true');
    expect(paintedCurrent()).toBe(1);

    enterBar();
    fireEvent.keyDown(item('season'), { key: 'ArrowLeft' });

    // DURANTE: o anel em «Biblioteca» tira o marcador — nenhum item pintado como atual.
    expect(document.activeElement).toBe(item('library'));
    expect(paintedCurrent()).toBe(0);

    fireEvent.keyDown(item('library'), { key: 'ArrowDown' });

    // DEPOIS: o anel volta à parede e a pill de destaque volta à tela da rota.
    expect(document.activeElement?.getAttribute('data-card-id')).toBe('wall:1');
    expect(item('season').getAttribute('data-current')).toBe('true');
    expect(paintedCurrent()).toBe(1);
  });
});

describe('the clear button wears the brand ring (defect 9-visual)', () => {
  it('draws the 3px brand band and the glow from CSS, without the accent fill', () => {
    const ring = blockOf(navCss(), '.tv-rail-search-clear::before');
    const focus = blockOf(navCss(), '.tv-rail-search-clear:focus,');

    expect(ring).not.toBe('');
    expect(ring).toContain('var(--tv-brand-grad)');
    expect(ring).toContain('mask-composite: exclude');
    expect(ring).toContain('padding: 3px');

    expect(focus).not.toBe('');
    expect(focus).toContain('255 77 141');
    expect(focus).toContain('255 154 61');
    // The TV mode's focus is the brand ring: the green token never ranks as the focus colour.
    expect(ring + focus).not.toContain('var(--accent)');
  });
});
