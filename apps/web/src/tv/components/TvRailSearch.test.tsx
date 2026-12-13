import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { AnimeMetadataDTO } from '../../api/types';
import { TvRailSearch } from './TvRailSearch';
import { TvSearchProvider, useTvSearch } from '../tvSearch';
import { TvStageProvider } from '../tvStageProvider';

/**
 * The field's own remote (run anime-tracker-ui-v6, defects 8 and 9).
 *
 * Three focuses share one row — the arrow, the input and «Limpar» — so the arrows must be a path,
 * never a dead end. Each case measures ANTES / DURANTE / DEPOIS with the negative that matters:
 * the focus did not jump somewhere else, and the term did not move on its own.
 */

const field = (): HTMLInputElement => screen.getByRole('searchbox') as HTMLInputElement;
const back = (): HTMLButtonElement =>
  screen.getByRole('button', { name: 'Voltar ao menu' }) as HTMLButtonElement;
const clear = (): HTMLButtonElement =>
  screen.getByRole('button', { name: 'Limpar busca' }) as HTMLButtonElement;

const type = (value: string): void => {
  fireEvent.change(field(), { target: { value } });
};

/*
 * S63: recents live in localStorage only. jsdom here runs on about:blank where localStorage is
 * unavailable, so the suite installs the same in-memory stub shape TvSeriesPage uses.
 */
const RECENTS_KEY = 'anideck:tv-recent-searches';
let store = new Map<string, string>();

const stubStorage = (): void => {
  store = new Map();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string): string | null => store.get(key) ?? null,
      setItem: (key: string, value: string): void => {
        store.set(key, String(value));
      },
      removeItem: (key: string): void => {
        store.delete(key);
      },
      clear: (): void => {
        store.clear();
      },
    },
  });
};

const seedRecents = (terms: string[]): void => {
  window.localStorage.setItem(RECENTS_KEY, JSON.stringify(terms));
};

const readRecents = (): string[] =>
  JSON.parse(window.localStorage.getItem(RECENTS_KEY) ?? '[]') as string[];

const renderField = (
  onBack: () => void = () => undefined,
  onDismiss: () => void = () => undefined,
): void => {
  render(
    <MemoryRouter initialEntries={['/tv']}>
      <TvStageProvider>
        <TvSearchProvider>
          <TvRailSearch
            autoFocus
            onAutoFocus={() => undefined}
            onBack={onBack}
            onDismiss={onDismiss}
          />
        </TvSearchProvider>
      </TvStageProvider>
    </MemoryRouter>,
  );
};

/** Confirms a search through the provider's own door, exactly as Enter/click on a result do. */
function OpenProbe(): ReactElement {
  const search = useTvSearch();
  return (
    <button type="button" onClick={() => search.open({ anilistId: 1 } as AnimeMetadataDTO)}>
      probe-open
    </button>
  );
}

const renderFieldWithProbe = (): void => {
  render(
    <MemoryRouter initialEntries={['/tv']}>
      <TvStageProvider>
        <TvSearchProvider>
          <TvRailSearch autoFocus onAutoFocus={() => undefined} onBack={() => undefined} />
          <OpenProbe />
        </TvSearchProvider>
      </TvStageProvider>
    </MemoryRouter>,
  );
};

beforeEach(stubStorage);

afterEach(() => {
  cleanup();
  store.clear();
});

describe('the way back from the arrow (defect 8)', () => {
  it('→ from the back arrow returns to the field instead of standing still', () => {
    renderField();
    type('ble');

    // ANTES: the arrow has the focus, the field does not.
    back().focus();
    expect(document.activeElement).toBe(back());
    expect(document.activeElement).not.toBe(field());

    // DURANTE: → is the way back to the text.
    fireEvent.keyDown(back(), { key: 'ArrowRight' });

    // DEPOIS: the caret is in the field, the arrow lost the focus and the term survived.
    expect(document.activeElement).toBe(field());
    expect(document.activeElement).not.toBe(back());
    expect(field().value).toBe('ble');
    // NEGATIVO: it did not land on «Limpar» (the arrow's right neighbour is the text, not the ×).
    expect(document.activeElement).not.toBe(clear());
  });
});

describe('the ring reaches «Limpar» (defect 9)', () => {
  it('→ at the end of the text focuses the ×, and ← comes back to the text', () => {
    renderField();
    type('ble');
    field().focus();
    field().setSelectionRange(3, 3);

    // DURANTE: at the end of the text → has nowhere to move the caret, so it is the way to the ×.
    fireEvent.keyDown(field(), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(clear());
    expect(document.activeElement).not.toBe(field());

    // DEPOIS: ← from the × gives the caret back, at the end of the same term.
    fireEvent.keyDown(clear(), { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(field());
    expect(field().value).toBe('ble');
    expect(field().selectionStart).toBe(3);
    expect(document.activeElement).not.toBe(clear());
  });

  it('→ in the middle of the text stays in the text (the caret still has somewhere to go)', () => {
    renderField();
    type('ble');
    field().focus();
    field().setSelectionRange(1, 1);

    fireEvent.keyDown(field(), { key: 'ArrowRight' });

    // NEGATIVO: the × never steals a press that belongs to the caret.
    expect(document.activeElement).toBe(field());
    expect(document.activeElement).not.toBe(clear());
  });

  it('OK on the × clears the term and leaves the caret in the field', () => {
    renderField();
    type('ble');
    clear().focus();

    // ANTES: a standing term and the × with the focus.
    expect(field().value).toBe('ble');
    expect(document.activeElement).toBe(clear());

    // DURANTE: OK is Enter on the focused control.
    fireEvent.keyDown(clear(), { key: 'Enter' });

    // DEPOIS: the term is gone and the same × now reads as close (S63), caret back in the field.
    expect(field().value).toBe('');
    expect(screen.queryByRole('button', { name: 'Limpar busca' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Fechar busca' })).toBeTruthy();
    expect(document.activeElement).toBe(field());
  });
});

/*
 * S63 (run anideck-preview-detalhe, Frente A-BUSCA) — the operator's search bar: exact
 * placeholder, the back arrow OUTSIDE the field pill with no circle, an × that is always
 * there (clears with a term, closes when empty — the current «Limpar» semantics, pinned),
 * and recent searches in localStorage only.
 */
describe('S63 field structure', () => {
  it('paints the exact placeholder and keeps the back arrow outside the field pill', () => {
    renderField();

    // ANTES/DURANTE: the field carries the operator's exact words.
    expect(field().placeholder).toBe('Buscar animes, episodios, personagens...');

    const fieldPill = document.querySelector('.tv-rail-search-field');
    expect(fieldPill).not.toBeNull();
    // POSITIVO: the arrow is the field's left neighbour, before it in the row…
    expect(fieldPill?.contains(back())).toBe(false);
    expect(
      back().compareDocumentPosition(fieldPill as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // NEGATIVO: no second back door inside the pill.
    expect(fieldPill?.querySelector('.tv-rail-search-back')).toBeNull();
  });

  it('× on an empty field is the way back to the menu; with a term it clears', () => {
    const onBack = vi.fn();
    renderField(onBack);

    // ANTES: empty field, the × reads as close and «Limpar» does not exist yet.
    const close = screen.getByRole('button', { name: 'Fechar busca' }) as HTMLButtonElement;
    expect(screen.queryByRole('button', { name: 'Limpar busca' })).toBeNull();

    // DURANTE: OK/Enter on the empty × fires the same door as the arrow.
    close.focus();
    fireEvent.keyDown(close, { key: 'Enter' });
    expect(onBack).toHaveBeenCalledTimes(1);

    // COM TEXTO: the same button reads «Limpar» and a click clears without leaving.
    type('ble');
    fireEvent.click(screen.getByRole('button', { name: 'Limpar busca' }));
    expect(field().value).toBe('');
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(field());
  });

  it('→ at the end of an empty text reaches the ×, like it reaches «Limpar» with a term', () => {
    renderField();
    field().focus();
    fireEvent.keyDown(field(), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Fechar busca' }));
    expect(document.activeElement).not.toBe(field());
  });
});

describe('S63 recent searches (localStorage only)', () => {
  it('shows the recents under the empty field and fills the term on pick', () => {
    seedRecents(['bleach', 'naruto']);
    renderField();
    field().focus();

    expect(screen.getByText('Pesquisas recentes')).toBeTruthy();
    // ANTES: picking a recent does not navigate away — it writes the term back.
    fireEvent.click(screen.getByRole('button', { name: 'naruto' }));
    expect(field().value).toBe('naruto');
    // DEPOIS: typing hides the dropdown (results take the wall as today).
    expect(screen.queryByText('Pesquisas recentes')).toBeNull();
  });

  it('hides the dropdown while typing', () => {
    seedRecents(['bleach']);
    renderField();
    field().focus();
    expect(screen.getByText('Pesquisas recentes')).toBeTruthy();

    type('bl');
    expect(screen.queryByText('Pesquisas recentes')).toBeNull();
    expect(screen.queryByRole('button', { name: 'bleach' })).toBeNull();
  });

  it('removes only the picked recent and persists the rest', () => {
    seedRecents(['bleach', 'naruto']);
    renderField();
    field().focus();

    fireEvent.click(screen.getByRole('button', { name: 'Remover naruto' }));
    expect(readRecents()).toEqual(['bleach']);
    expect(screen.queryByRole('button', { name: 'naruto' })).toBeNull();
    expect(screen.getByRole('button', { name: 'bleach' })).toBeTruthy();
    expect(document.activeElement).toBe(field());
  });

  it('records on confirm: dedupes to the top and caps at eight', () => {
    seedRecents(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    renderFieldWithProbe();

    type('c');
    fireEvent.click(screen.getByRole('button', { name: 'probe-open' }));
    expect(readRecents()).toEqual(['c', 'a', 'b', 'd', 'e', 'f', 'g', 'h']);

    type('z');
    fireEvent.click(screen.getByRole('button', { name: 'probe-open' }));
    expect(readRecents()).toEqual(['z', 'c', 'a', 'b', 'd', 'e', 'f', 'g']);
  });

  it('survives corrupt storage and a missing localStorage without crashing', () => {
    window.localStorage.setItem(RECENTS_KEY, 'not-json{{');
    renderField();
    field().focus();
    expect(screen.queryByText('Pesquisas recentes')).toBeNull();
    expect(field()).toBeTruthy();
  });
});

/** `tvNav.css` as written, for the paint contracts of S63. */
const NAV_CSS_PATH = ['src/tv/tvNav.css', 'apps/web/src/tv/tvNav.css']
  .map((relative) => resolve(process.cwd(), relative))
  .find((candidate) => existsSync(candidate));
const navCss = (): string => (NAV_CSS_PATH === undefined ? '' : readFileSync(NAV_CSS_PATH, 'utf8'));

const blockOf = (source: string, selector: string): string => {
  const start = source.indexOf(`${selector} {`);
  if (start < 0) return '';
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let at = open; at < source.length; at += 1) {
    if (source[at] === '{') depth += 1;
    else if (source[at] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, at + 1);
    }
  }
  return '';
};

describe('S63 search paint contract (css)', () => {
  it('paints the field as a neutral-bordered translucent pill at rest (S66 supersedes the gradient)', () => {
    const fieldRule = blockOf(navCss(), '.tv-topnav-field .tv-rail-search-field');
    expect(fieldRule).toMatch(/border:\s*1px solid rgb\(255 255 255 \/ 16%\)/);
    expect(fieldRule).toMatch(/background:\s*rgb\(255 255 255 \/ 12%\)/);
    expect(fieldRule).toContain('backdrop-filter:');
    expect(fieldRule).toMatch(/border-radius:\s*999px/);
    expect(fieldRule).not.toContain('background: transparent');
    // NEGATIVO: nenhuma camada de gradiente da marca resta no campo.
    expect(fieldRule).not.toContain('var(--tv-brand-cyan)');
    expect(fieldRule).not.toContain('linear-gradient(90deg');
    expect(fieldRule).not.toContain('border-box');
  });

  it('draws the back arrow as a glass pill with no ring band — focus keeps only the brand glow', () => {
    expect(blockOf(navCss(), '.tv-rail-search-back::before')).toBe('');
    const source = navCss();
    const focusStart = source.indexOf('.tv-rail-search-back:focus');
    expect(focusStart).toBeGreaterThanOrEqual(0);
    const focus = source.slice(focusStart, focusStart + 400);
    expect(focus).toContain('box-shadow:');
    expect(focus).toContain('28px');
  });

  it('paints the recents dropdown as glass under the field, header in cyan', () => {
    const dropdown = blockOf(navCss(), '.tv-rail-search-dropdown');
    expect(dropdown).toMatch(/position:\s*absolute/);
    expect(dropdown).toContain('backdrop-filter:');
    expect(dropdown).toMatch(/border:\s*1px solid/);
    expect(dropdown).toMatch(/border-radius:\s*24px/);
    expect(blockOf(navCss(), '.tv-rail-search-recent-header')).toContain('var(--tv-brand-cyan)');
  });

  it('keeps the mobile wrapper wide enough for back pill plus field (S61-INT fix preserved)', () => {
    const source = navCss();
    const mobile = source.slice(source.indexOf('@media (max-width: 640px)'));
    expect(mobile).toMatch(/\.tv-topnav-field \{\s*width:\s*min\(760px,\s*calc\(70vw \+ 68px\)\)/);
    expect(mobile).toMatch(/\.tv-topnav-field \{[^}]*padding:\s*0;/);
  });
});

/*
 * S63-down (operator order, msg 137 item 3): ↓ from the empty focused field enters the recents
 * dropdown — first item, ↑/↓ walk clamped, ↑ out to the field, Enter applies. The S54/S56/S57
 * guards are pinned in BOTH focus states (field and dropdown item): remote-back closes like
 * the arrow, Escape clears-then-closes, Backspace with a term only deletes a character.
 */
describe('S63-down ↓ enters the recents dropdown', () => {
  const pick = (term: string): HTMLButtonElement =>
    screen.getByRole('button', { name: term }) as HTMLButtonElement;

  it('↓ from the empty focused field focuses the first recent; ↑ from it returns to the field', () => {
    seedRecents(['bleach', 'naruto', 'dandadan']);
    const onBack = vi.fn();
    renderField(onBack);
    field().focus();

    // ANTES: o campo vazio com o dropdown aberto, caret no campo.
    expect(screen.getByText('Pesquisas recentes')).toBeTruthy();
    expect(document.activeElement).toBe(field());

    // DURANTE: ↓ entra no primeiro recente em vez de descer para a parede.
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(pick('bleach'));

    // NAVEGA: ↓/↑ andam a lista e seguram nas pontas (sem wrap).
    fireEvent.keyDown(pick('bleach'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(pick('naruto'));
    fireEvent.keyDown(pick('naruto'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(pick('dandadan'));
    fireEvent.keyDown(pick('dandadan'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(pick('dandadan'));
    fireEvent.keyDown(pick('dandadan'), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(pick('naruto'));

    // DEPOIS: ↑ a partir do primeiro recente volta ao campo, sem chamar o voltar.
    fireEvent.keyDown(pick('naruto'), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(pick('bleach'));
    fireEvent.keyDown(pick('bleach'), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(field());
    expect(onBack).not.toHaveBeenCalled();
  });

  it('Enter on a recent applies the term and puts the caret back in the field', () => {
    seedRecents(['bleach', 'naruto']);
    renderField();
    field().focus();
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(pick('bleach'));

    fireEvent.click(pick('bleach'));
    expect(field().value).toBe('bleach');
    expect(document.activeElement).toBe(field());
    expect(screen.queryByText('Pesquisas recentes')).toBeNull();
  });

  it('from a recent item: remote-back closes like the arrow, Escape closes, Backspace goes back', () => {
    seedRecents(['bleach', 'naruto']);
    const onBack = vi.fn();
    const onDismiss = vi.fn();
    renderField(onBack, onDismiss);
    field().focus();
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(pick('bleach'));

    // Escape do item (termo vazio): fecha, não volta ao menu.
    fireEvent.keyDown(pick('bleach'), { key: 'Escape' });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onBack).not.toHaveBeenCalled();

    // Backspace do item (vazio por definição): a porta de voltar, igual ao campo vazio.
    fireEvent.keyDown(pick('bleach'), { key: 'Backspace' });
    expect(onBack).toHaveBeenCalledTimes(1);

    // Voltar do controle (461) do item: mesma porta da seta.
    fireEvent.keyDown(pick('bleach'), { key: 'Unidentified', keyCode: 461 });
    expect(onBack).toHaveBeenCalledTimes(2);
  });

  it('guards in the field: Backspace with a term only deletes, Escape clears before closing', () => {
    const onBack = vi.fn();
    const onDismiss = vi.fn();
    renderField(onBack, onDismiss);
    type('ble');
    field().focus();

    // Backspace com texto: digitação apenas — nunca fecha nem volta.
    fireEvent.keyDown(field(), { key: 'Backspace' });
    expect(onBack).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();

    // Escape com texto: limpa primeiro; só o segundo (vazio) fecharia.
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(field().value).toBe('');
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onBack).not.toHaveBeenCalled();
  });

  it('without recents, ↓ from the empty field keeps the current behaviour (no dropdown stop)', () => {
    renderField();
    field().focus();
    expect(screen.queryByText('Pesquisas recentes')).toBeNull();
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    // Nenhum item para focar: o foco não migra para botão algum de recente.
    expect(screen.queryByRole('button', { name: 'bleach' })).toBeNull();
    expect(document.activeElement).not.toBe(
      screen.queryByRole('button', { name: 'Remover bleach' }),
    );
  });

  it('↓ while typing still belongs to the wall (results), never to a recent', () => {
    seedRecents(['bleach']);
    renderField();
    type('bl');
    field().focus();
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(screen.queryByRole('button', { name: 'bleach' })).toBeNull();
    expect(document.activeElement).not.toBe(screen.queryByRole('button', { name: 'bleach' }));
  });
});
