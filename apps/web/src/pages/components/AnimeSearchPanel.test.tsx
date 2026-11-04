import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { SearchInput } from '@ravileal/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/client';
import type { AnimeMetadataDTO } from '../../api/types';
import { AnimeSearchPanel, SEARCH_DEBOUNCE_MS } from './AnimeSearchPanel';
import type { AnimeSearchPanelHandle } from './AnimeSearchPanel';

/**
 * T20.2 acceptance for the inline AniList search: the 400 ms debounce, the immediate submit, the
 * aborted previous request, the results kept on error, `409 already_tracked` inline and the two
 * empty states. Adding is delegated to the page, so `onAdd` is the recording boundary here.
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

const renderPanel = (
  term: string,
  onAdd: (selected: AnimeMetadataDTO) => Promise<void> = vi.fn().mockResolvedValue(undefined),
): ReturnType<typeof render> => render(<AnimeSearchPanel term={term} onAdd={onAdd} />);

/** Mirrors the library header: the page owns the term and asks the panel to submit on Enter. */
function SearchHarness({
  onAdd,
}: {
  onAdd: (selected: AnimeMetadataDTO) => Promise<void>;
}): ReactElement {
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
    render(<SearchHarness onAdd={vi.fn().mockResolvedValue(undefined)} />);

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
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar' }));

    expect(await screen.findByText('Já está na biblioteca')).toBeTruthy();
    expect(screen.getByText('Yagate Kimi ni Naru')).toBeTruthy();
    expect(screen.queryByText('Não foi possível adicionar')).toBeNull();
  });

  it('calls onAdd with the selected anime', async () => {
    stubSearch();
    const onAdd = vi.fn().mockResolvedValue(undefined);
    renderPanel('yagate', onAdd);

    await screen.findByText('Yagate Kimi ni Naru');
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar' }));

    await waitFor(() => expect(onAdd).toHaveBeenCalledWith(anime));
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
