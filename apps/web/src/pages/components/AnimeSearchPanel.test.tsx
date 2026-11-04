import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { SearchInput } from '@ravileal/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/client';
import type { AddMode } from '../../api/series';
import type { AnimeMetadataDTO } from '../../api/types';
import { AnimeSearchPanel, SEARCH_DEBOUNCE_MS } from './AnimeSearchPanel';
import type { AnimeSearchPanelHandle } from './AnimeSearchPanel';

/**
 * T20.2/T21.1 acceptance for the inline AniList search: the 400 ms debounce, the immediate submit,
 * the aborted previous request, the results kept on error, `409 already_tracked` inline and the two
 * empty states. Every result is the library's poster card and the add lives on the cover's `+`,
 * which asks for the monitoring mode; `onAdd` is the recording boundary here.
 */

type AddHandler = (selected: AnimeMetadataDTO, mode: AddMode) => Promise<void>;

const addHandler = (): AddHandler => vi.fn().mockResolvedValue(undefined);

/** Clicks the cover's `+` and returns the mode dialog it opens. */
const openModeDialog = async (): Promise<HTMLElement> => {
  fireEvent.click(await screen.findByRole('button', { name: 'Adicionar Yagate Kimi ni Naru' }));
  return screen.findByRole('dialog', { name: 'Adicionar Yagate Kimi ni Naru' });
};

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
  status: 'FINISHED',
  coverImage: null,
};

const jsonResponse = (body: unknown, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

interface SearchCall {
  url: string;
}

/** Stubs the metadata search route and records every request. */
const stubSearch = (
  handler: (url: string) => Response | Promise<Response> = () => jsonResponse([anime]),
): { calls: SearchCall[]; fetchMock: ReturnType<typeof vi.fn> } => {
  const calls: SearchCall[] = [];
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    calls.push({ url });
    return Promise.resolve(handler(url));
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
};

const renderPanel = (term: string, onAdd: AddHandler = addHandler()): ReturnType<typeof render> =>
  render(<AnimeSearchPanel term={term} onAdd={onAdd} />);

/** Mirrors the library header: the page owns the term and asks the panel to submit on Enter. */
function SearchHarness({ onAdd }: { onAdd: AddHandler }): ReactElement {
  const [term, setTerm] = useState('');
  const panel = useRef<AnimeSearchPanelHandle>(null);

  return (
    <div>
      <form
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          panel.current?.submitNow();
        }}
      >
        <SearchInput
          value={term}
          onChange={setTerm}
          ariaLabel="Buscar anime no AniList"
          clearLabel="Limpar busca"
        />
      </form>
      <AnimeSearchPanel ref={panel} term={term} onAdd={onAdd} />
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('AnimeSearchPanel — the AniList search (T20.2)', () => {
  it('waits 400 ms of typing before searching', async () => {
    vi.useFakeTimers();
    const { fetchMock } = stubSearch();

    renderPanel('Yagate');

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
    render(<SearchHarness onAdd={addHandler()} />);

    fireEvent.change(screen.getByLabelText('Buscar anime no AniList'), {
      target: { value: 'Yagate' },
    });
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.submit(screen.getByRole('search'));
    });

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

    const view = renderPanel('Yagate');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    view.rerender(<AnimeSearchPanel term="Yagate Kimi" onAdd={vi.fn()} />);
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

    const view = renderPanel('yagate');
    expect(await screen.findByText('Yagate Kimi ni Naru')).toBeTruthy();

    view.rerender(<AnimeSearchPanel term="yagate kimi" onAdd={vi.fn()} />);

    expect(await screen.findByText('AniList indisponível')).toBeTruthy();
    expect(screen.getByText('Yagate Kimi ni Naru')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    await waitFor(() =>
      expect(calls.filter((call) => call.url.endsWith('q=yagate+kimi'))).toHaveLength(2),
    );
  });

  it('renders 409 already_tracked as an inline message on the panel', async () => {
    stubSearch();
    const onAdd = vi.fn().mockRejectedValue(new ApiError(409, 'already_tracked', 'Conflict'));
    renderPanel('yagate', onAdd);

    await screen.findByText('Yagate Kimi ni Naru');
    const dialog = await openModeDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Baixar tudo' }));

    expect(await screen.findByText('Já está na biblioteca')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('Yagate Kimi ni Naru')).toBeTruthy();
    expect(screen.queryByText('Não foi possível adicionar')).toBeNull();
  });

  it('renders the result as a poster card and keeps the add on the cover corner', async () => {
    stubSearch();
    const { container } = renderPanel('yagate');

    await screen.findByText('Yagate Kimi ni Naru');

    expect(container.querySelector('.ui-item-grid--grid')).not.toBeNull();
    expect(container.querySelector('.ui-item-grid--grid .ui-item--poster')).not.toBeNull();

    const coverButton = screen.getByRole('button', { name: 'Adicionar Yagate Kimi ni Naru' });
    expect(coverButton.closest('.ui-item-cover-action')).not.toBeNull();
    // An AniList entry has no series id yet, so the card never navigates.
    expect(container.querySelector('.ui-item--poster a')).toBeNull();
  });

  it('opens the mode dialog from the cover button with the three labelled rows', async () => {
    stubSearch();
    renderPanel('yagate');

    await screen.findByText('Yagate Kimi ni Naru');
    const dialog = await openModeDialog();

    expect(within(dialog).getByRole('button', { name: 'Baixar tudo' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Baixar futuros episódios' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Não monitorar' })).toBeTruthy();
    expect(within(dialog).getByText('Baixa também os episódios que já saíram')).toBeTruthy();
    expect(
      within(dialog).getByText('Segue o que ainda vai ao ar, sem baixar o que já saiu'),
    ).toBeTruthy();
    expect(within(dialog).getByText('Entra na biblioteca sem baixar nada')).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it.each([
    ['Baixar tudo', 'all'],
    ['Baixar futuros episódios', 'future'],
    ['Não monitorar', 'none'],
  ])('calls onAdd with the anime and the %s mode', async (label, mode) => {
    stubSearch();
    const onAdd = addHandler();
    renderPanel('yagate', onAdd);

    await screen.findByText('Yagate Kimi ni Naru');
    const dialog = await openModeDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: label }));

    await waitFor(() => expect(onAdd).toHaveBeenCalledWith(anime, mode));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('renders the search prompt when the term is empty', () => {
    const { fetchMock } = stubSearch();

    renderPanel('');

    expect(screen.getByText('Busque um anime no AniList')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('renders Nenhum anime encontrado when the api answers nothing', async () => {
    stubSearch(() => jsonResponse([]));

    renderPanel('zzz');

    expect(await screen.findByText('Nenhum anime encontrado')).toBeTruthy();
  });
});
