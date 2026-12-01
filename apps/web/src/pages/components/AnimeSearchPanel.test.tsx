import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/client';
import type { AnimeMetadataDTO } from '../../api/types';
import {
  AnimeSearchCombobox,
  AnimeSearchPanel,
  SEARCH_DEBOUNCE_MS,
  SUGGESTION_DEBOUNCE_MS,
  SUGGESTION_MIN_CHARS,
  addModeRows,
  partialMatchScore,
  rankSuggestions,
  suggestionFromCache,
} from './AnimeSearchPanel';
import type { AnimeSearchPanelHandle } from './AnimeSearchPanel';

/**
 * T42 acceptance for the library search.
 *
 * The panel keeps its T20.2/T26.4 behaviour (400 ms debounce, immediate submit, aborted previous
 * request, results kept on error, the two empty states) and loses the cover `+`: a result **only
 * opens** the preview, which is the one page that adds a series. The type-ahead is the new half:
 * two characters minimum, a 250 ms pause, a WAI-ARIA listbox with arrow navigation, and a
 * normalised prefix cache so deleting a character costs no call.
 *
 * The old `+` case is rewritten, not deleted: it now asserts that the same click opens the entry
 * and creates nothing.
 */

const anime: AnimeMetadataDTO = {
  anilistId: 101_573,
  malId: 37_786,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: 'やがて君になる',
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  status: 'RELEASING',
  coverImage: null,
  bannerImage: null,
  airDates: {},
  relations: [],
};

const second: AnimeMetadataDTO = {
  ...anime,
  anilistId: 999,
  titleRomaji: 'Yagate Kimi ni Naru OVA',
  titleEnglish: null,
  titleNative: null,
};

const bleach: AnimeMetadataDTO = {
  ...anime,
  anilistId: 269,
  titleRomaji: 'Bleach',
  titleEnglish: 'Bleach',
  titleNative: 'BLEACH',
  synonyms: ['Bleach: Burīchi'],
};

const naruto: AnimeMetadataDTO = {
  ...anime,
  anilistId: 20,
  titleRomaji: 'Naruto',
  titleEnglish: 'Naruto',
  titleNative: 'ナルト',
  synonyms: [],
};

const jsonResponse = (body: unknown, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

/** Stubs the metadata search route and records every request. */
const stubSearch = (
  handler: (url: string) => Response | Promise<Response> = () => jsonResponse([anime]),
): { calls: string[]; fetchMock: ReturnType<typeof vi.fn> } => {
  const calls: string[] = [];
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    calls.push(url);
    return Promise.resolve(handler(url));
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
};

/** The result grid alone (`term` is its only input), for the debounce/abort cases. */
function PanelHarness({ term }: { term: string }): ReactElement {
  return (
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<AnimeSearchPanel term={term} />} />
        <Route path="/anilist/:id" element={<div>prévia do anime</div>} />
      </Routes>
    </MemoryRouter>
  );
}

/** The type-ahead alone, so its 250 ms timer is the only request in flight. */
function ComboboxHarness({
  onSelect = vi.fn(),
  onSubmit = vi.fn(),
}: {
  onSelect?: (picked: AnimeMetadataDTO) => void;
  onSubmit?: () => void;
}): ReactElement {
  const [term, setTerm] = useState('');
  return (
    <MemoryRouter>
      <AnimeSearchCombobox
        value={term}
        onChange={setTerm}
        onSubmit={onSubmit}
        onSelect={onSelect}
      />
    </MemoryRouter>
  );
}

/** Both pieces wired the way the library page wires them. */
function SearchPage(): ReactElement {
  const [term, setTerm] = useState('');
  const panel = useRef<AnimeSearchPanelHandle>(null);
  const navigate = useNavigate();

  return (
    <div>
      <form
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          panel.current?.submitNow();
        }}
      >
        <AnimeSearchCombobox
          value={term}
          onChange={setTerm}
          onSubmit={() => panel.current?.submitNow()}
          onSelect={(picked) => {
            setTerm('');
            navigate(`/anilist/${picked.anilistId}`);
          }}
        />
      </form>
      <AnimeSearchPanel ref={panel} term={term} />
    </div>
  );
}

function PageHarness(): ReactElement {
  return (
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<SearchPage />} />
        <Route path="/anilist/:id" element={<div>prévia do anime</div>} />
      </Routes>
    </MemoryRouter>
  );
}

const searchInput = (): HTMLInputElement =>
  screen.getByRole('combobox', { name: 'Buscar anime no AniList' }) as HTMLInputElement;

const typeInCombobox = (value: string): void => {
  fireEvent.change(searchInput(), { target: { value } });
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('AnimeSearchPanel — the result grid (T20.2)', () => {
  it('waits 400 ms of typing before searching', async () => {
    vi.useFakeTimers();
    const { fetchMock } = stubSearch();

    render(<PanelHarness term="Yagate" />);

    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS - 1);
    });
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/metadata/search?q=Yagate');
  });

  it('submits immediately on Enter, without waiting for the debounce', async () => {
    vi.useFakeTimers();
    const { fetchMock } = stubSearch();
    render(<PageHarness />);

    typeInCombobox('Yagate');
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.keyDown(searchInput(), { key: 'Enter' });
      await Promise.resolve();
    });

    // The panel's request is the Enter submit; the combobox's own 250 ms timer was cleared first.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/metadata/search?q=Yagate');
  });

  it('aborts the previous request when the term changes', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      signals.push(init?.signal ?? undefined);
      return new Promise<Response>(() => undefined);
    });
    vi.stubGlobal('fetch', fetchMock);

    const view = render(<PanelHarness term="Yagate" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    view.rerender(<PanelHarness term="Yagate Kimi" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
  });

  it('keeps the query and the previous results when the search fails, and offers retry', async () => {
    const { calls } = stubSearch((url) =>
      url === '/api/v1/metadata/search?q=yagate+kimi'
        ? jsonResponse(
            {
              statusCode: 503,
              error: 'Service Unavailable',
              message: 'AniList indisponível',
            },
            503,
          )
        : jsonResponse([anime]),
    );

    const view = render(<PanelHarness term="yagate" />);
    expect(await screen.findByText('Yagate Kimi ni Naru')).toBeTruthy();

    view.rerender(<PanelHarness term="yagate kimi" />);

    expect(await screen.findByText('AniList indisponível')).toBeTruthy();
    expect(screen.getByText('Yagate Kimi ni Naru')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    await waitFor(() =>
      expect(calls.filter((url) => url === '/api/v1/metadata/search?q=yagate+kimi')).toHaveLength(
        2,
      ),
    );
  });

  it('renders the result as a poster card with no add control at all', async () => {
    stubSearch();
    const { container } = render(<PanelHarness term="yagate" />);

    await screen.findByText('Yagate Kimi ni Naru');

    expect(container.querySelector('.ui-item-grid--grid')).not.toBeNull();
    expect(container.querySelector('.ui-item-grid--grid .ui-item--poster')).not.toBeNull();
    // T42 removed the cover `+` and its dialog: the verb lives on the preview page.
    expect(screen.queryByRole('button', { name: 'Adicionar Yagate Kimi ni Naru' })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();

    const lead = container.querySelector('.ui-item--poster a');
    expect(lead?.getAttribute('href')).toBe('/anilist/101573');
  });

  it('opens the entry preview from the result card without adding (the reworked + case)', async () => {
    const { fetchMock } = stubSearch();
    render(<PanelHarness term="yagate" />);

    const link = await screen.findByRole('link', { name: /Yagate Kimi ni Naru/ });
    fireEvent.click(link);

    expect(await screen.findByText('prévia do anime')).toBeTruthy();
    // Navigation is the whole click: no dialog, no POST, no add call of any kind.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      fetchMock.mock.calls.every(([input]) => String(input).startsWith('/api/v1/metadata/')),
    ).toBe(true);
  });

  it('renders the search prompt when the term is empty', () => {
    const { fetchMock } = stubSearch();

    render(<PanelHarness term="" />);

    expect(screen.getByText('Busque um anime no AniList')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not search on a single character', async () => {
    vi.useFakeTimers();
    const { fetchMock } = stubSearch();

    render(<PanelHarness term="y" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS * 2);
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByText('Busque um anime no AniList')).toBeTruthy();
  });

  it('renders Nenhum anime encontrado when the api answers nothing', async () => {
    stubSearch(() => jsonResponse([]));

    render(<PanelHarness term="zzz" />);

    expect(await screen.findByText('Nenhum anime encontrado')).toBeTruthy();
  });
});

describe('AnimeSearchCombobox — the type-ahead (T42)', () => {
  it('does not search with one character and searches with two', async () => {
    vi.useFakeTimers();
    const { fetchMock } = stubSearch();

    render(<ComboboxHarness />);

    typeInCombobox('y');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SUGGESTION_DEBOUNCE_MS + 50);
    });
    expect(fetchMock).not.toHaveBeenCalled();

    typeInCombobox('ya');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SUGGESTION_DEBOUNCE_MS);
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/metadata/search?q=ya');
    expect(SUGGESTION_MIN_CHARS).toBe(2);
  });

  it('is a proper combobox: listbox, autocomplete, expansion and an active descendant', async () => {
    stubSearch();
    render(<ComboboxHarness />);

    const input = searchInput();
    expect(input.getAttribute('role')).toBe('combobox');
    expect(input.getAttribute('aria-autocomplete')).toBe('list');
    expect(input.getAttribute('aria-expanded')).toBe('false');

    typeInCombobox('yagate');

    const listbox = await screen.findByRole('listbox', { name: 'Sugestões de anime' });
    await waitFor(() => expect(input.getAttribute('aria-expanded')).toBe('true'));
    expect(input.getAttribute('aria-controls')).toBe(listbox.id);
    expect(within(listbox).getAllByRole('option')).toHaveLength(1);
    expect(input.getAttribute('aria-activedescendant')).toBeNull();

    fireEvent.keyDown(input, { key: 'ArrowDown' });

    const option = within(listbox).getByRole('option', { name: /Yagate Kimi ni Naru/ });
    expect(option.getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(option.id);
  });

  it('walks the suggestions with the arrow keys and opens the highlighted one with Enter', async () => {
    stubSearch(() => jsonResponse([anime, second]));
    const onSelect = vi.fn();
    const onSubmit = vi.fn();
    render(<ComboboxHarness onSelect={onSelect} onSubmit={onSubmit} />);

    typeInCombobox('yagate');
    await screen.findByRole('listbox', { name: 'Sugestões de anime' });
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));

    const input = searchInput();
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onSelect).toHaveBeenCalledWith(second);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('opens the first suggestion with Enter when none is highlighted (T48)', async () => {
    stubSearch();
    const onSubmit = vi.fn();
    const onSelect = vi.fn();
    render(<ComboboxHarness onSelect={onSelect} onSubmit={onSubmit} />);

    typeInCombobox('yagate');
    await screen.findByRole('listbox', { name: 'Sugestões de anime' });

    fireEvent.keyDown(searchInput(), { key: 'Enter' });

    // T48: Enter opens the best partial match instead of re-running the search.
    expect(onSelect).toHaveBeenCalledWith(anime);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('clears the term, closes the list and keeps the focus on Escape (T48)', async () => {
    stubSearch();
    render(<ComboboxHarness />);

    typeInCombobox('yagate');
    await screen.findByRole('listbox', { name: 'Sugestões de anime' });

    const input = searchInput();
    input.focus();
    fireEvent.keyDown(input, { key: 'Escape' });

    expect(screen.queryByRole('listbox')).toBeNull();
    expect(searchInput().value).toBe('');
    expect(document.activeElement).toBe(searchInput());
  });

  it('clears the term, the suggestions and the focus from the × button (T48)', async () => {
    stubSearch();
    render(<ComboboxHarness />);

    typeInCombobox('yagate');
    await screen.findByRole('listbox', { name: 'Sugestões de anime' });

    fireEvent.click(screen.getByRole('button', { name: 'Limpar busca' }));

    expect(searchInput().value).toBe('');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(searchInput());
  });

  it('serves a shorter prefix from the cache instead of calling the api again', async () => {
    const { fetchMock } = stubSearch();

    render(<ComboboxHarness />);

    typeInCombobox('yagate');
    await screen.findByRole('listbox', { name: 'Sugestões de anime' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Deleting characters is a prefix of what was already answered: no second AniList call.
    typeInCombobox('yag');
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('opens the preview when a suggestion is clicked, and adds nothing', async () => {
    stubSearch();
    render(<PageHarness />);

    typeInCombobox('yagate');
    const option = await screen.findByRole('option', { name: /Yagate Kimi ni Naru/ });
    fireEvent.click(option);

    expect(await screen.findByText('prévia do anime')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('clears the list when the term drops below the minimum', async () => {
    stubSearch();
    render(<ComboboxHarness />);

    typeInCombobox('yagate');
    await screen.findByRole('listbox', { name: 'Sugestões de anime' });

    typeInCombobox('y');

    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('shows partial word matches while typing: "ble" leads with Bleach (T48)', async () => {
    stubSearch(() => jsonResponse([naruto, anime, bleach]));
    render(<ComboboxHarness />);

    typeInCombobox('ble');

    const listbox = await screen.findByRole('listbox', { name: 'Sugestões de anime' });
    const options = await within(listbox).findAllByRole('option');
    expect(options[0]?.textContent).toContain('Bleach');
    // Naruto and Yagate contain no word starting with `ble`: the dropdown is not noise.
    expect(within(listbox).queryByText('Naruto')).toBeNull();
    expect(within(listbox).queryByText('Yagate Kimi ni Naru')).toBeNull();
  });

  it('keeps both word-prefix matches for "naru", ordered by the score (T48)', async () => {
    stubSearch(() => jsonResponse([anime, naruto]));
    render(<ComboboxHarness />);

    typeInCombobox('naru');

    const listbox = await screen.findByRole('listbox', { name: 'Sugestões de anime' });
    const options = await within(listbox).findAllByRole('option');
    expect(options.map((option) => option.textContent)).toHaveLength(2);
    expect(options[0]?.textContent).toContain('Naruto');
    expect(options[1]?.textContent).toContain('Yagate Kimi ni Naru');
  });
});

describe('suggestionFromCache', () => {
  it('answers an exact key, a longer cached prefix and nothing when no title matches', () => {
    const cache = new Map<string, AnimeMetadataDTO[]>([['yagate kimi ni naru', [anime]]]);

    expect(suggestionFromCache(cache, 'yagate kimi ni naru')).toEqual([anime]);
    expect(suggestionFromCache(cache, 'yagate kimi')).toEqual([anime]);
    expect(suggestionFromCache(cache, 'naruto')).toBeNull();
    expect(suggestionFromCache(cache, '')).toBeNull();
  });
});

describe('partialMatchScore / rankSuggestions — partial word matches (T48)', () => {
  it('scores an exact title above a prefix above a word inside the title', () => {
    expect(partialMatchScore(bleach, 'bleach')).toBe(10);
    expect(partialMatchScore(bleach, 'ble')).toBe(9);
    expect(partialMatchScore(anime, 'kimi')).toBe(8);
    expect(partialMatchScore(naruto, 'naru')).toBe(9);
    expect(partialMatchScore(anime, 'naru')).toBe(8);
    expect(partialMatchScore(anime, 'rgat')).toBe(0);
  });

  it('drops entries that match no word and keeps the api list when nothing matches at all', () => {
    expect(rankSuggestions([naruto, bleach], 'ble')).toEqual([bleach]);
    // Nothing scored: the api's own answer is kept instead of an empty dropdown.
    expect(rankSuggestions([naruto, bleach], 'zz')).toEqual([naruto, bleach]);
  });

  it('orders by score, then by the api matchScore, then by the api order', () => {
    // A title that starts with the term beats one that only has the word inside it.
    expect(rankSuggestions([anime, naruto], 'naru')).toEqual([naruto, anime]);
    expect(rankSuggestions([naruto, bleach], 'ble')).toEqual([bleach]);

    // Same score: the api's matchScore decides, then AniList's answer order.
    const insideOne = { ...anime, matchScore: 2 };
    const insideTwo = {
      ...naruto,
      titleRomaji: 'Uzumaki Naruto',
      titleEnglish: null,
      titleNative: null,
      matchScore: 7,
    };
    expect(rankSuggestions([insideOne, insideTwo], 'naru')).toEqual([insideTwo, insideOne]);
    expect(rankSuggestions([insideOne, { ...insideTwo, matchScore: 2 }], 'naru')).toEqual([
      insideOne,
      { ...insideTwo, matchScore: 2 },
    ]);
  });
});

describe('addModeRows — the three choices the preview renders (T26.4)', () => {
  it('offers the sweep, the follow and the plain bookmark for a releasing show', () => {
    const rows = addModeRows({ ...anime, status: 'RELEASING', episodesTotal: 13 });

    expect(rows.map((row) => row.mode)).toEqual(['all', 'future', 'none']);
    expect(rows[0]?.label).toBe('Baixar tudo e acompanhar');
    expect(rows[1]?.label).toBe('Baixar e acompanhar');
    expect(rows[2]?.label).toBe('Apenas adicionar');
  });

  it('hides the follow for a FINISHED or CANCELLED entry', () => {
    for (const status of ['FINISHED', 'CANCELLED']) {
      const rows = addModeRows({ ...anime, status });
      expect(rows.map((row) => row.mode)).toEqual(['all', 'none']);
      expect(rows[0]?.label).toBe('Baixar tudo');
    }
  });

  it('says the sweep also follows a releasing show with a known episode count', () => {
    const rows = addModeRows({ ...anime, status: 'RELEASING', episodesTotal: 13 });
    expect(rows[0]?.description).toBe(
      'Baixa o que já saiu e continua acompanhando os próximos episódios',
    );
  });

  it('never builds a row the api would reject', () => {
    const rows = addModeRows(anime);
    expect(rows.map((row) => row.mode)).toEqual(expect.arrayContaining(['all', 'none']));
    expect(new Set(rows.map((row) => row.mode)).size).toBe(rows.length);
  });
});

describe('AnimeSearchPanel — the ApiError surface', () => {
  it('renders an api failure as an alert, not as an exception', async () => {
    stubSearch(() => jsonResponse({ message: 'AniList indisponível' }, 503));
    const error = new ApiError(503, 'service_unavailable', 'AniList indisponível');

    expect(error.status).toBe(503);
    render(<PanelHarness term="yagate" />);

    expect(await screen.findByText('AniList indisponível')).toBeTruthy();
  });
});
