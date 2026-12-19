import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlaybackDTO } from '../../api/types';
import type { TvEpisode, TvSeriesDetail } from '../tvSeriesApi';
import { TvSeriesPage } from '../TvSeriesPage';

/**
 * The season screen, end to end (onda 4 of `docs/plans/episode-item-refactor.md`).
 *
 * The screen no longer decides a row: it renders `EpisodeCard` from `deriveEpisodeCardState` and
 * `actionsFor`. What these tests assert is that the flow the viewer lives through still happens
 * through that card — the whole download journey, an episode whose file was deleted elsewhere, and
 * the three control swaps whose focus the T81 rule protects — with the API as the only script.
 *
 * Every assertion is about what a viewer can see: the kind the card reports (`data-episode-state`),
 * the control that exists, the focus marker, the band and the ring. No test reaches into the
 * screen's state.
 */

const HASH = '0123456789abcdef0123456789abcdef01234567';

const playback = (overrides: Partial<PlaybackDTO> = {}): PlaybackDTO => ({
  enabled: true,
  mode: 'file',
  hash: HASH,
  file_index: 0,
  title: 'S01E01',
  hls_url: null,
  playerBaseUrl: '',
  playerToken: '',
  subtitle: { state: 'ptbr', source: 'embedded', translated: false, track: null },
  playerUrl: 'http://player.local:8482/watch',
  ...overrides,
});

const episode = (overrides: Partial<TvEpisode> = {}): TvEpisode => {
  const hasFile = overrides.hasFile === true;
  return {
    id: 194,
    seriesId: 4,
    season: 1,
    number: 1,
    title: null,
    airDate: '2026-10-02T16:53:00.000Z',
    monitored: true,
    hasFile,
    watched: false,
    aired: true,
    file: null,
    status: 'ready',
    download: null,
    pack: null,
    synthetic: false,
    progress: null,
    thumbUrl: null,
    playback: hasFile ? { state: 'ready', reason: null } : { state: 'no_file', reason: null },
    ...overrides,
  };
};

const season = (episodeRow: TvEpisode): TvSeriesDetail => ({
  id: 4,
  anilistId: 101573,
  malId: 37786,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: null,
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  season: 1,
  rootFolder: '/animes/Yagate Kimi ni Naru',
  monitored: true,
  autoDownload: true,
  airingStatus: 'FINISHED',
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  coverImage: null,
  description: null,
  bannerImage: null,
  descriptionPt: null,
  genres: [],
  studios: [],
  averageScore: null,
  createdAt: '2026-11-07T22:28:08.956Z',
  relations: [],
  episodes: [episodeRow],
});

/** The api's own shape: the payload is the body (measured with `curl` against the sandbox). */
const jsonResponse = (body: unknown, status = 200): Response => {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => text,
    json: async () => JSON.parse(text) as unknown,
  } as unknown as Response;
};

interface Api {
  /** The episode of the one-season fixture; mutate it to script the story. */
  row: TvEpisode;
  answer: PlaybackDTO | null;
  /** `POST …/watch` calls, in order. */
  watch: string[];
  /** `DELETE …/file` calls, in order. */
  deletes: string[];
  /** `POST …/cancel` calls, in order. */
  cancels: string[];
  /** How many times the season was read (the screen's own re-reads included). */
  reads: number;
}

/**
 * A tiny api with the three routes the flow needs, and a mutable episode so a test can say "now the
 * queue accepted it", "now the file landed", "someone deleted the file". Unlisted requests fail
 * loudly: a stray read is never silent.
 */
const stubApi = (initial: TvEpisode, initialAnswer: PlaybackDTO | null): Api => {
  const api: Api = {
    row: initial,
    answer: initialAnswer,
    watch: [],
    deletes: [],
    cancels: [],
    reads: 0,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = (init.method ?? 'GET').toUpperCase();

      if (method === 'GET' && /\/api\/v1\/series\/4$/.test(url)) {
        api.reads += 1;
        return Promise.resolve(jsonResponse(season(api.row)));
      }
      if (method === 'GET' && /\/api\/v1\/episodes\/194\/playback$/.test(url)) {
        return Promise.resolve(
          api.answer === null
            ? jsonResponse({ error: 'no_download' }, 404)
            : jsonResponse(api.answer),
        );
      }
      if (method === 'POST' && /\/api\/v1\/series\/4\/episodes\/1\/1\/watch$/.test(url)) {
        api.watch.push(url);
        api.row = episode({
          ...api.row,
          download: {
            queueItemId: 'q-1',
            state: 'queued',
            phase: 'preparing',
            infoHash: null,
            prepareError: null,
            lastError: null,
            jumpedAt: null,
          },
        });
        api.answer = null;
        return Promise.resolve(
          jsonResponse({ queueItemId: 'q-1', state: 'preparing', playback: null }, 202),
        );
      }
      if (method === 'POST' && /\/api\/v1\/queue\/q-1\/cancel$/.test(url)) {
        api.cancels.push(url);
        api.row = episode({ ...api.row, download: null });
        return Promise.resolve(jsonResponse({ id: 'q-1', state: 'cancelled' }));
      }
      if (method === 'DELETE' && /\/api\/v1\/series\/4\/episodes\/1\/1\/file$/.test(url)) {
        api.deletes.push(url);
        api.row = episode({ ...api.row, hasFile: false, status: 'ready', progress: null });
        api.answer = null;
        return Promise.resolve(jsonResponse(undefined, 204));
      }
      return Promise.reject(new Error(`unexpected request: ${method} ${url}`));
    }),
  );
  return api;
};

const renderPage = (): void => {
  render(
    <MemoryRouter initialEntries={['/series/4']}>
      <Routes>
        <Route path="/series/:id" element={<TvSeriesPage />} />
        <Route path="/play" element={<p>player</p>} />
      </Routes>
    </MemoryRouter>,
  );
};

/** The one card of the fixture. */
const card = async (): Promise<HTMLElement> => {
  await waitFor(() => expect(document.querySelector('[data-card-id="1:1"]')).not.toBeNull());
  return document.querySelector<HTMLElement>('[data-card-id="1:1"]') as HTMLElement;
};

const kindOf = (node: HTMLElement): string | null => node.getAttribute('data-episode-state');
const control = (id: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-${id}-id="1:1"]`);
const press = (key: string): void => {
  fireEvent.keyDown(window, { key });
};
const click = (node: HTMLElement | null): void => {
  if (node === null) throw new Error('the control is not on screen');
  fireEvent.click(node);
};
const reloadSeason = async (): Promise<void> => {
  // The screen ignores the first `pageshow` of a document (it is the one that brought the viewer
  // here); a second one is the browser saying the page is live again — the real user path after the
  // player. Firing it twice is what makes the test's first call mean "read the season again".
  fireEvent(window, new Event('pageshow'));
  fireEvent(window, new Event('pageshow'));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the whole journey of one episode (onda 4)', () => {
  it('goes Baixar → preparando → baixando → baixado → excluir → removendo → Baixar de novo', async () => {
    const api = stubApi(episode({}), null);
    renderPage();

    // 1. No file, nothing in flight: the one verb that leaves this state.
    let node = await card();
    expect(kindOf(node)).toBe('missing');
    expect(control('download')).not.toBeNull();
    expect(control('cancel')).toBeNull();
    expect(control('delete')).toBeNull();
    // Nothing is in flight: the row says there is no file, it does not promise to watch while it
    // downloads something nobody started.
    expect(node.getAttribute('aria-label')).toContain('sem arquivo');

    // 2. Baixar queues it, and the row paints the queue row it just created.
    click(control('download'));
    await waitFor(() => expect(api.watch).toHaveLength(1));
    await waitFor(async () => expect(kindOf(await card())).toBe('preparing'));
    node = await card();
    // The shared corner: the download took `Baixar`'s place, and the row says why.
    expect(control('download')).toBeNull();
    expect(control('cancel')).not.toBeNull();
    expect(node.getAttribute('aria-label')).toContain('Aguardando o download começar…');

    // 3. The player accepted the torrent: bytes move, and the row is watchable while it lands
    // (T64). The queue row is part of the answer's identity, so this is a new question — the
    // screen asks it again and paints the live answer.
    api.row = episode({
      id: 194,
      download: {
        queueItemId: 'q-1',
        state: 'downloading',
        phase: 'downloading',
        infoHash: null,
        prepareError: null,
        lastError: null,
        jumpedAt: null,
      },
    });
    api.answer = playback({
      mode: 'live',
      subtitle: { state: 'live', source: 'none', translated: false, track: null },
    });
    await reloadSeason();
    await waitFor(async () => expect(kindOf(await card())).toBe('downloading'));
    node = await card();
    await waitFor(() => expect(node.getAttribute('data-playable')).toBe('true'));
    expect(control('cancel')).not.toBeNull();
    expect(control('download')).toBeNull();

    // 4. The file landed: play and the trash, no cancel, no download.
    api.row = episode({ id: 194, hasFile: true, status: 'imported' });
    api.answer = playback();
    await reloadSeason();
    await waitFor(async () => expect(kindOf(await card())).toBe('downloaded'));
    node = await card();
    expect(control('delete')).not.toBeNull();
    expect(control('cancel')).toBeNull();
    expect(control('download')).toBeNull();
    expect(node.getAttribute('aria-label')).toContain('pronto para assistir');

    // 5. Excluir is a question first, on the control itself.
    click(control('delete'));
    await waitFor(() => expect(control('delete')?.getAttribute('data-delete-armed')).toBe('true'));
    expect(api.deletes).toHaveLength(0);

    // 6. The second press deletes; the card keeps its place, with the removal ring on the trash.
    click(control('delete'));
    await waitFor(() => expect(api.deletes).toHaveLength(1));
    await waitFor(async () => expect(kindOf(await card())).toBe('removing'));
    node = await card();
    expect(node.closest('.tv-series-item-wrap')?.getAttribute('data-removing')).toBe('true');
    expect(control('delete')?.getAttribute('data-delete-busy')).toBe('true');
    expect(control('delete')?.querySelector('.tv-series-delete-ring')).toBeTruthy();
    expect(control('download')).toBeNull();
    expect(control('cancel')).toBeNull();

    // 7. The api confirmed: the row stays in its place, the state spoken and never painted, with
    // the removal ring on the trash (the file is already gone from the read — T74).
    await waitFor(() => expect(node.getAttribute('aria-label')).toContain('removido'));
    expect(node.closest('.tv-series-item-wrap')?.getAttribute('data-removal')).toBe('true');
    expect(node.closest('.tv-series-item-wrap')?.getAttribute('data-removing')).toBe('true');
    expect(control('delete')?.querySelector('.tv-series-delete-ring')).toBeTruthy();
    expect(api.row.hasFile).toBe(false);

    // 8. When the window closes, the episode is re-grabbable again: Baixar is back, enabled, in the
    // very frame the removal ends — and the ring is on it (T70/T80).
    await waitFor(async () => expect(kindOf(await card())).toBe('missing'), { timeout: 9000 });
    node = await card();
    expect(node.closest('.tv-series-item-wrap')?.getAttribute('data-removing')).toBe('false');
    expect(control('download')).not.toBeNull();
    expect(control('download')?.hasAttribute('disabled')).toBe(false);
    expect(document.querySelector('[data-tv-removal-band]')).toBeNull();
  }, 20000);
});

describe('an episode whose file was deleted elsewhere', () => {
  /**
   * The measured defect, at the screen (T84 §1): the api kept `hasFile: true` for a file the player
   * answered `file_missing` for, so 133 rows of one measured load painted the success badge
   * "pronto para assistir" directly above "O arquivo deste episódio não está mais no disco.". The
   * badge belongs to the resolved state, so a negative answer may not carry it.
   */
  it('says the file is gone without a success badge over it', async () => {
    stubApi(
      episode({ id: 194, hasFile: true, status: 'imported' }),
      playback({
        enabled: false,
        mode: 'none',
        hash: null,
        file_index: null,
        reason: 'file_missing',
      }),
    );
    renderPage();

    const node = await card();
    await waitFor(() => expect(kindOf(node)).toBe('failed'));
    expect(node.getAttribute('data-playable')).toBe('false');
    expect(node.getAttribute('aria-label')).toContain(
      'O arquivo deste episódio não está mais no disco.',
    );
    // No success badge anywhere on the card: the badge describes what the row offers, and this row
    // offers nothing to watch. T87: the badge never reaches the pixels at all.
    expect(within(node).queryByText('pronto para assistir')).toBeNull();
    expect(node.textContent).not.toContain('pronto para assistir');
    expect(node.querySelector('.tv-series-seal')).toBeNull();
  });

  it('spec 58: while the /playback answer has not arrived, the row is neutral — no success/play', async () => {
    const api = stubApi(episode({ id: 194, hasFile: true, status: 'imported' }), playback());
    // The answer is held on the wire: the row has its file but no live /playback proof yet.
    const held: { release: () => void } = { release: () => {} };
    const wait = new Promise<void>((resolve) => {
      held.release = resolve;
    });
    const mocked = vi.mocked(fetch);
    const original = mocked.getMockImplementation();
    mocked.mockImplementation((input: RequestInfo | URL, init: RequestInit = {}) => {
      if (/\/episodes\/194\/playback$/.test(String(input)))
        return wait.then(() => (original as NonNullable<typeof original>)(input, init));
      return (original as NonNullable<typeof original>)(input, init);
    });
    renderPage();

    const node = await card();
    await waitFor(() => expect(kindOf(node)).toBe('unanswered'));
    // ANTES: neutro, sem badge/selo/play de sucesso, com retry e delete; o dado ainda está no disco.
    expect(node.getAttribute('data-playable')).toBe('false');
    expect(node.getAttribute('aria-label')).not.toContain('pronto para assistir');
    expect(node.getAttribute('aria-label')).not.toContain('baixado');
    expect(node.getAttribute('aria-label')).toContain('não verificado');
    expect(node.querySelector('[data-tv-orb]')?.getAttribute('data-tv-orb')).toBe('retry');
    expect(control('delete')).not.toBeNull();
    expect(api.reads).toBeGreaterThanOrEqual(1);

    // DEPOIS: a resposta enabled:true + DTO ready muda para baixado/pronto/play.
    await act(async () => {
      held.release();
      await wait;
    });
    await waitFor(() => expect(kindOf(node)).toBe('downloaded'));
    expect(node.getAttribute('data-playable')).toBe('true');
    expect(node.getAttribute('aria-label')).toContain('pronto para assistir');
    expect(node.querySelector('[data-status-tag]')?.getAttribute('data-status-tag')).toBe(
      'baixado',
    );
  });

  it('stops offering play and gets Baixar back on the next read, with no reload of the document', async () => {
    const api = stubApi(episode({ id: 194, hasFile: true, status: 'imported' }), playback());
    renderPage();

    const before = await card();
    await waitFor(() => expect(before.getAttribute('data-playable')).toBe('true'));
    expect(kindOf(before)).toBe('downloaded');
    expect(control('delete')).not.toBeNull();

    // Another client deleted the file: the api has nothing to serve, and the answer the screen held
    // must not survive its episode.
    api.row = episode({ id: 194, hasFile: false, status: 'ready' });
    api.answer = null;
    await reloadSeason();

    await waitFor(async () => expect(kindOf(await card())).toBe('missing'));
    const after = await card();
    // The same element: the season was re-read, not remounted.
    expect(after).toBe(before);
    expect(after.getAttribute('data-playable')).toBe('false');
    expect(control('download')).not.toBeNull();
    expect(control('delete')).toBeNull();
    expect(after.getAttribute('aria-label')).toContain('sem arquivo');
  });
});

/**
 * Samples the screen while an action runs, at 25 ms — the same cadence the live proof uses.
 *
 * What is asserted on every frame is the T81 invariant, not a transition: a row that says it has a
 * sub-focus must be painting the control that sub-focus belongs to, and that control must be the one
 * the ring's next OK would press.
 */
const sampleWhile = async (action: () => void, ms = 600): Promise<string[]> => {
  const frames: string[] = [];
  const snapshot = (): void => {
    const node = document.querySelector<HTMLElement>('[data-card-id="1:1"]');
    if (node === null) return;
    if (node.getAttribute('data-subfocus') !== 'true') return;
    const focused = ['download', 'cancel', 'delete'].filter(
      (verb) =>
        node
          .querySelector<HTMLElement>(`[data-${verb}-id="1:1"]`)
          ?.getAttribute(`data-${verb}-focused`) === 'true',
    );
    frames.push(focused.join(','));
  };
  action();
  const timer = setInterval(snapshot, 25);
  snapshot();
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
  clearInterval(timer);
  return frames;
};

const focusRow = async (): Promise<void> => {
  for (let step = 0; step < 6; step += 1) {
    if (document.activeElement?.getAttribute('data-card-id') === '1:1') return;
    press('ArrowUp');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  expect(document.activeElement?.getAttribute('data-card-id')).toBe('1:1');
};

describe('the three control swaps follow the focus (T81)', () => {
  it('Baixar → Cancelar: the sub-focus moves into the corner that took its place', async () => {
    const api = stubApi(episode({}), null);
    renderPage();
    const node = await card();
    await focusRow();

    press('ArrowRight');
    await waitFor(() =>
      expect(control('download')?.getAttribute('data-download-focused')).toBe('true'),
    );
    expect(node.getAttribute('data-subfocus')).toBe('true');

    const frames = await sampleWhile(() => press('Enter'));
    await waitFor(() => expect(api.watch).toHaveLength(1));
    await waitFor(async () => expect(kindOf(await card())).toBe('preparing'));

    // The corner is now the cancel, and it is the one wearing the focus.
    expect(control('download')).toBeNull();
    expect(control('cancel')?.getAttribute('data-cancel-focused')).toBe('true');
    expect(
      document.querySelector<HTMLElement>('[data-card-id="1:1"]')?.getAttribute('data-subfocus'),
    ).toBe('true');
    // No frame claimed a sub-focus without painting the control it belongs to.
    expect(frames.filter((frame) => frame === '')).toEqual([]);
  });

  it('Excluir → Baixar: the deleted file hands the corner and the focus to the download', async () => {
    stubApi(episode({ id: 194, hasFile: true, status: 'imported' }), playback());
    renderPage();
    const node = await card();
    await waitFor(() => expect(node.getAttribute('data-playable')).toBe('true'));
    await focusRow();

    press('ArrowRight');
    await waitFor(() =>
      expect(control('delete')?.getAttribute('data-delete-focused')).toBe('true'),
    );

    click(control('delete'));
    await waitFor(() => expect(control('delete')?.getAttribute('data-delete-armed')).toBe('true'));
    click(control('delete'));

    // The removal ends with `Baixar` in the trash's place, and the focus with it.
    await waitFor(async () => expect(kindOf(await card())).toBe('missing'), { timeout: 9000 });
    await waitFor(() => expect(control('download')).not.toBeNull());
    const after = await card();
    expect(after.getAttribute('data-subfocus')).toBe('true');
    expect(control('download')?.getAttribute('data-download-focused')).toBe('true');
  }, 20000);

  it('Cancelar → Baixar: a dropped download gives the corner back, focus included', async () => {
    stubApi(
      episode({
        id: 194,
        download: {
          queueItemId: 'q-1',
          state: 'downloading',
          phase: 'downloading',
          infoHash: null,
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
      }),
      null,
    );
    renderPage();
    const node = await card();
    await waitFor(() => expect(kindOf(node)).toBe('downloading'));
    await focusRow();

    press('ArrowRight');
    await waitFor(() =>
      expect(control('cancel')?.getAttribute('data-cancel-focused')).toBe('true'),
    );

    // The cancel asks first, then cancels; the answer is a read with no download behind it.
    click(control('cancel'));
    await waitFor(() =>
      expect(control('cancel')?.getAttribute('data-cancel-confirm')).toBe('true'),
    );
    click(control('cancel'));

    await waitFor(async () => expect(kindOf(await card())).toBe('missing'));
    await waitFor(() => expect(control('download')).not.toBeNull());
    expect((await card()).getAttribute('data-subfocus')).toBe('true');
    expect(control('download')?.getAttribute('data-download-focused')).toBe('true');
  });
});

/** A compile-time reminder that the screen is the only thing this suite mounts. */
const _screen: () => ReactElement = TvSeriesPage;
void _screen;
void screen;
