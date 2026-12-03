import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { LibrarySearch } from './LibrarySearch';

/**
 * T-H7 — the search that moved into the library header.
 *
 * The field is the header's copy of the one term the app has: it reads and writes `?q=`, the same
 * URL the rail's combobox writes, so there is no second search and no second route. The shortcut is
 * a reading of the keyboard, not state of its own: `/` focuses the field from anywhere, and only
 * while no other editable element already owns the keystroke.
 */

function LocationProbe(): ReactElement {
  const { pathname, search } = useLocation();
  return <div data-testid="location">{`${pathname}${search}`}</div>;
}

const location = (): string => screen.getByTestId('location').textContent ?? '';

const renderSearch = (path = '/', extra?: ReactElement): ReturnType<typeof render> =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <LibrarySearch />
      {extra}
      <LocationProbe />
    </MemoryRouter>,
  );

const field = (): HTMLInputElement =>
  screen.getByRole('searchbox', { name: 'Buscar na biblioteca' }) as HTMLInputElement;

afterEach(cleanup);

describe('LibrarySearch — the library term in the header (T-H7)', () => {
  it('reads the term already in ?q= and shows the slash badge', () => {
    const { container } = renderSearch('/?q=bleach');

    expect(field().value).toBe('bleach');
    expect(field().placeholder).toBe('Buscar na biblioteca');
    expect(container.querySelector('.library-search-key')?.textContent).toBe('/');
  });

  it('draws the mockup field: 256 wide, 32 tall, 8 radius, magnifier and the slash badge', () => {
    const { container } = renderSearch();

    const wrap = container.querySelector<HTMLElement>('.library-search');
    // The width is handed to the stylesheet so the phone block can still take the whole row.
    expect(wrap?.style.getPropertyValue('--library-search-width')).toBe('256px');
    expect(field().style.height).toBe('32px');
    expect(field().style.borderRadius).toBe('8px');
    expect(container.querySelector('.library-search-icon')).not.toBeNull();
    expect(container.querySelector('.library-search-key')?.textContent).toBe('/');
  });

  it('writes each keystroke to ?q= without losing the status pill', async () => {
    renderSearch('/?status=finished');

    fireEvent.change(field(), { target: { value: 'ble' } });

    await waitFor(() => expect(location()).toBe('/?status=finished&q=ble'));
  });

  it('focuses the field from anywhere when / is pressed', () => {
    renderSearch();
    expect(document.activeElement).not.toBe(field());

    fireEvent.keyDown(document.body, { key: '/' });

    expect(document.activeElement).toBe(field());
  });

  it('leaves the slash alone while another field owns the keyboard', () => {
    renderSearch('/', <input aria-label="outro campo" />);

    const other = screen.getByRole('textbox', { name: 'outro campo' }) as HTMLInputElement;
    other.focus();
    fireEvent.keyDown(other, { key: '/' });

    expect(document.activeElement).toBe(other);
  });

  it('clears the term with Escape and keeps the focus on the field', async () => {
    renderSearch('/?q=ble');

    const input = field();
    input.focus();
    fireEvent.keyDown(input, { key: 'Escape' });

    await waitFor(() => expect(location()).toBe('/'));
    expect(field().value).toBe('');
    expect(document.activeElement).toBe(field());
  });
});
