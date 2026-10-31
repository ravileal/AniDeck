import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AddSeriesDialog } from './AddSeriesDialog';
import type { AnimeMetadataDTO, SeriesDTO } from '../../api/types';

/**
 * T9.18 acceptance for the add dialog: the kit `Switch` labelled `Baixar automaticamente` is
 * checked by default, reset to `true` on every opening and sent verbatim with the add.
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

const created: SeriesDTO = {
  id: 7,
  anilistId: anime.anilistId,
  malId: anime.malId,
  titleRomaji: anime.titleRomaji,
  titleEnglish: anime.titleEnglish,
  titleNative: anime.titleNative,
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  season: 1,
  rootFolder: '/animes/Yagate Kimi ni Naru',
  monitored: true,
  autoDownload: true,
  coverImage: null,
  createdAt: '2026-10-30T03:00:00.000Z',
};

const jsonResponse = (body: unknown, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

interface AddCall {
  url: string;
  body: { anilistId: number; autoDownload?: boolean } | null;
}

/** Stubs the two calls the dialog makes and records every add body. */
const stubApi = (): { adds: AddCall[]; fetchMock: ReturnType<typeof vi.fn> } => {
  const adds: AddCall[] = [];
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.startsWith('/api/v1/metadata/search')) {
      return Promise.resolve(jsonResponse([anime]));
    }
    if (url === '/api/v1/series' && (init?.method ?? 'GET') === 'POST') {
      const body = JSON.parse(String(init?.body)) as AddCall['body'];
      adds.push({ url, body });
      return Promise.resolve(
        jsonResponse({ ...created, autoDownload: body?.autoDownload ?? true }, 201),
      );
    }
    return Promise.reject(new Error(`unexpected request: ${url}`));
  });
  vi.stubGlobal('fetch', fetchMock);
  return { adds, fetchMock };
};

const openDialog = (onAdded: (series: SeriesDTO) => void = vi.fn()): ReturnType<typeof render> =>
  render(<AddSeriesDialog open onClose={() => undefined} onAdded={onAdded} />);

const searchAndAdd = async (): Promise<void> => {
  fireEvent.change(screen.getByLabelText('Buscar anime no AniList'), {
    target: { value: 'Yagate' },
  });
  await screen.findByText('Yagate Kimi ni Naru', {}, { timeout: 3_000 });
  fireEvent.click(screen.getByRole('button', { name: 'Adicionar' }));
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('AddSeriesDialog — automatic download switch (T9.18)', () => {
  it('shows the labelled switch checked by default, with the helper text', () => {
    stubApi();
    openDialog();

    const toggle = screen.getByRole('switch', { name: 'Baixar automaticamente' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('Baixar automaticamente')).toBeTruthy();
    expect(
      screen.getByText('Ao adicionar, baixa o melhor lançamento de cada episódio sem arquivo'),
    ).toBeTruthy();
  });

  it('sends autoDownload: true with the add by default', async () => {
    const { adds } = stubApi();
    const onAdded = vi.fn();
    openDialog(onAdded);

    await searchAndAdd();

    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    expect(adds).toEqual([
      { url: '/api/v1/series', body: { anilistId: 101_573, autoDownload: true } },
    ]);
  });

  it('sends autoDownload: false when the user turns the switch off', async () => {
    const { adds } = stubApi();
    const onAdded = vi.fn();
    openDialog(onAdded);

    fireEvent.click(screen.getByRole('switch', { name: 'Baixar automaticamente' }));
    await searchAndAdd();

    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    expect(adds[0]?.body).toEqual({ anilistId: 101_573, autoDownload: false });
  });

  it('resets the switch to true every time the dialog opens', async () => {
    stubApi();
    const onAdded = vi.fn();
    const view = render(<AddSeriesDialog open onClose={() => undefined} onAdded={onAdded} />);

    const toggle = screen.getByRole('switch', { name: 'Baixar automaticamente' });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    view.rerender(<AddSeriesDialog open={false} onClose={() => undefined} onAdded={onAdded} />);
    view.rerender(<AddSeriesDialog open onClose={() => undefined} onAdded={onAdded} />);

    await waitFor(() =>
      expect(
        screen.getByRole('switch', { name: 'Baixar automaticamente' }).getAttribute('aria-checked'),
      ).toBe('true'),
    );
  });
});
