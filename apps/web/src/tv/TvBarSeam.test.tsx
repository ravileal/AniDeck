import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TvShelfPage } from './TvShelfPage';
import { TvShellPage } from './TvShellPage';

/**
 * The seam between the shelf's ring and the top bar, measured on the real shell.
 *
 * The two halves are owned by different files: the shelf hands the ring up on `↑` from its first
 * line (and `←` from the first column), and the bar answers the stage's `railToken`; `↓`/`Escape`
 * on the bar hand it back through `gridToken`. This suite is the contract between them — it fails
 * if either side changes protocol alone.
 *
 * State transitions, each measured before/during/after with a positive and a negative assertion:
 *
 * ```
 *   wall ──↑/←──▶ bar ──↓──▶ wall (same card)
 *   bar ──s──▶ field ──Escape──▶ cleared ──Escape──▶ bar items ──↓──▶ wall
 * ```
 */

const jsonResponse = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

const series = (id: number): unknown => ({
  id,
  anilistId: 1000 + id,
  malId: null,
  titleRomaji: `Anime ${String(id).padStart(2, '0')}`,
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 12,
  season: 1,
  rootFolder: '/animes',
  monitored: true,
  autoDownload: true,
  airingStatus: 'FINISHED',
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  coverImage: `https://img.invalid/cover-${String(id)}.jpg`,
  genres: [],
  description: null,
  studios: [],
  averageScore: null,
  bannerImage: null,
  descriptionPt: null,
  createdAt: '2026-10-30T03:00:00.000Z',
});

/** Seven series, no episodes: one «Biblioteca» wall of seven posters in three tracks. */
const stubWall = (): void => {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/v1/metadata/search')) return Promise.resolve(jsonResponse([]));
      if (/^\/api\/v1\/series\/\d+\/episodes$/.test(url)) return Promise.resolve(jsonResponse([]));
      if (url.startsWith('/api/v1/series'))
        return Promise.resolve(
          jsonResponse(Array.from({ length: 7 }, (_, index) => series(index + 1))),
        );
      return Promise.resolve(jsonResponse([]));
    }),
  );
};

const renderShell = (): void => {
  render(
    <MemoryRouter initialEntries={['/tv?tv=1']}>
      <TvShellPage>
        <TvShelfPage gridColumns={3} />
      </TvShellPage>
    </MemoryRouter>,
  );
};

const barItem = (id: string): HTMLElement =>
  document.querySelector(`[data-tv-topnav-item][data-item-id="${id}"]`) as HTMLElement;
const cards = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-tv-card]'));
const focusedId = (): string | null | undefined =>
  document.querySelector('[data-tv-card][data-focused="true"]')?.getAttribute('data-card-id');
const field = (): HTMLInputElement | null => document.querySelector('[data-tv-rail-search] input');

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the shelf ⇄ bar seam', () => {
  it('goes wall → bar on ↑ and back to the same card on ↓', async () => {
    stubWall();
    renderShell();
    await waitFor(() => expect(cards()).toHaveLength(7));
    await waitFor(() => expect(focusedId()).toBe('library:series:1'));

    // ANTES: the ring is on the wall; the bar paints nothing focused.
    expect(barItem('library')).not.toBe(document.activeElement);
    expect(focusedId()).toBe('library:series:1');

    // DURANTE: ↑ from the first line hands the ring up. The bar item becomes the one selection and
    // the wall lets go of its paint — the stop is remembered, not kept lit (v7 defect 4).
    fireEvent.keyDown(cards()[0] as HTMLElement, { key: 'ArrowUp' });
    await waitFor(() => expect(document.activeElement).toBe(barItem('library')));
    expect(focusedId()).toBeUndefined();
    expect(document.activeElement?.hasAttribute('data-tv-topnav-item')).toBe(true);

    // → walks the bar, never the wall; still exactly one painted control.
    fireEvent.keyDown(barItem('library'), { key: 'ArrowRight' });
    await waitFor(() => expect(document.activeElement).toBe(barItem('season')));
    expect(focusedId()).toBeUndefined();

    // DEPOIS: ↓ hands the ring back to the card it left, painted again.
    fireEvent.keyDown(barItem('season'), { key: 'ArrowDown' });
    await waitFor(() => expect(document.activeElement).toBe(cards()[0]));
    expect(focusedId()).toBe('library:series:1');
    expect(document.activeElement?.hasAttribute('data-tv-topnav-item')).toBe(false);
  });

  it('opens the field with `s`, clears with Escape, and returns to the wall with ↓', async () => {
    stubWall();
    renderShell();
    await waitFor(() => expect(cards()).toHaveLength(7));
    await waitFor(() => expect(focusedId()).toBe('library:series:1'));

    // ANTES: no field anywhere.
    expect(field()).toBeNull();

    // `s` from the wall: the field paints inside the bar and holds the caret.
    fireEvent.keyDown(window, { key: 's' });
    await waitFor(() => expect(field()).not.toBeNull());
    expect(document.activeElement).toBe(field());
    expect(document.querySelector('[data-tv-topnav]')?.contains(field())).toBe(true);
    // The bar's items are gone and the wall paints no card while the field is open: the caret is the
    // one control with the ring (v7 defects 4 and 7).
    expect(barItem('library')).toBeNull();
    expect(focusedId()).toBeUndefined();

    fireEvent.change(field() as HTMLInputElement, { target: { value: 'ble' } });
    expect((field() as HTMLInputElement).value).toBe('ble');

    // Escape clears the query but keeps the field — «limpar» is not «fechar».
    fireEvent.keyDown(field() as HTMLInputElement, { key: 'Escape' });
    expect((field() as HTMLInputElement).value).toBe('');
    expect(field()).not.toBeNull();

    // The second Escape closes the field and the ring lands back on the wall card it left
    // (run anime-tracker-ui-v4): closing the search returns the viewer to browsing, not to
    // the bar's first item.
    fireEvent.keyDown(field() as HTMLInputElement, { key: 'Escape' });
    await waitFor(() => expect(field()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(cards()[0]));

    // DEPOIS: the wall holds the ring, on the card it left.
    expect(focusedId()).toBe('library:series:1');
  });
});
