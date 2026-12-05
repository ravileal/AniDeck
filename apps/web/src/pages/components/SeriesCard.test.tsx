import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ItemGridLayout } from '@ravileal/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SeriesCard,
  episodeAvailability,
  episodePlaybackTarget,
  remainingLabel,
  seriesStatusTag,
} from './SeriesCard';
import type { EpisodeDTO, PlaybackDTO, SeriesDTO } from '../../api/types';

/**
 * T9.4 acceptance for the library card, updated by T26.4: the cover and the title are one link to
 * the detail screen (so clicking the artwork navigates) and the mode marker is never inside that
 * anchor. The marker used to toggle `monitored` on the spot — a boolean could not express the five
 * modes the api now offers — so it opens the mode dialog instead; it still reports the current state
 * through `aria-pressed` and it never navigates.
 */

const series: SeriesDTO = {
  id: 7,
  anilistId: 104103,
  malId: 114417,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: 'やがて君になる',
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  season: 1,
  rootFolder: '/animes',
  monitored: true,
  autoDownload: true,
  airingStatus: null,
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  coverImage: 'https://cdn.example/file/anime/cover/large/yagate.jpg',
  bannerImage: null,
  genres: [],
  description: null,
  descriptionPt: null,
  studios: [],
  averageScore: null,
  createdAt: '2026-10-30T03:00:00.000Z',
};

/**
 * The payload `GET /api/v1/series` answers for an announced show: the airing derivation takes the
 * first episode AniList has not aired as the premiere, so the number and the instant always arrive
 * together (`series.airing.spec.ts` pins that rule on a real AniList node). A card spec may not
 * inject a `nextEpisodeAt` the api cannot produce — and `null` is the other legal answer, for a row
 * AniList has not dated yet.
 */
const announced = (premiereAt: string | null): Partial<SeriesDTO> => ({
  airingStatus: 'NOT_YET_RELEASED',
  nextEpisodeNumber: premiereAt === null ? null : 1,
  nextEpisodeAt: premiereAt,
});

const renderCard = (
  overrides: Partial<SeriesDTO> = {},
  onOpenMode: (target: SeriesDTO) => void = vi.fn(),
  layout?: ItemGridLayout,
  now?: number,
): ReturnType<typeof render> =>
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route
          path="/"
          element={
            <SeriesCard
              series={{ ...series, ...overrides }}
              onOpenMode={onOpenMode}
              layout={layout}
              now={now}
            />
          }
        />
        <Route path="/series/:id" element={<div>detalhe da série</div>} />
      </Routes>
    </MemoryRouter>,
  );

const episode = (number: number, { hasFile }: { hasFile: boolean }): EpisodeDTO => ({
  id: number,
  seriesId: 7,
  season: 1,
  number,
  title: null,
  airDate: null,
  monitored: true,
  hasFile,
  watched: false,
  progress: null,
  thumbUrl: null,
  aired: true,
  file: null,
  status: hasFile ? 'imported' : 'ready',
  download: null,
  pack: null,
  synthetic: false,
});

const jsonResponse = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

const stubDetail = (body: unknown): ReturnType<typeof vi.fn> => {
  const mock = vi.fn(() => Promise.resolve(jsonResponse(body)));
  vi.stubGlobal('fetch', mock);
  return mock;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('SeriesCard', () => {
  it('links the cover and the title to /series/:id with a single focusable link', () => {
    renderCard();

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);

    const link = links[0] as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/series/7');
    // The kit renders the cover and the title inside the same lead anchor.
    expect(link.classList.contains('ui-item-lead')).toBe(true);

    const image = link.querySelector('img');
    expect(image).not.toBeNull();
    expect(image?.getAttribute('src')).toBe(series.coverImage);
    expect(within(link).getByText('Yagate Kimi ni Naru')).toBeTruthy();
  });

  it('puts the initials fallback inside the same link when there is no cover', () => {
    renderCard({ coverImage: null });

    // The kit's Item keeps the meta line inside the lead anchor, so the link name is
    // "title + meta"; match on the title instead of the exact string.
    const link = screen.getByRole('link', { name: /Yagate Kimi ni Naru/ });
    expect(link.querySelector('img')).toBeNull();
    expect(within(link as HTMLElement).getByText('YK')).toBeTruthy();
  });

  it('puts the monitor control on the cover corner, outside the anchor', () => {
    const onOpenMode = vi.fn();
    const { container } = renderCard({}, onOpenMode);

    const marker = screen.getByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' });
    // The kit's coverAction slot is a sibling of the lead, so the control never nests in the link
    // and clicking it cannot navigate.
    expect(marker.closest('a')).toBeNull();
    expect(marker.closest('.ui-item-cover-action')).not.toBeNull();
    expect(marker.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(marker);
    // The card is presentational: the page owns the dialog and the write, the card only reports
    // which series was opened.
    expect(onOpenMode).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }));
    expect(marker.closest('a')).toBeNull();
    // Clicking the marker opens a dialog; it must not have navigated to the detail route.
    expect(container.textContent).not.toContain('detalhe da série');
  });

  it('reports the monitored state on the cover corner and ships no presentational badge', () => {
    const { container: monitored } = renderCard({ monitored: true });

    const onToggle = screen.getByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' });
    expect(onToggle.getAttribute('aria-pressed')).toBe('true');
    // The corner glyph is the bookmark the card always drew, filled while monitored, and the
    // colour states the same fact the fill does.
    const glyph = onToggle.querySelector('svg');
    expect(glyph).not.toBeNull();
    expect(glyph?.getAttribute('fill')).toBe('currentColor');
    expect(onToggle.getAttribute('style')).toContain('--ui-accent');
    // A second, decorative marker next to the button would read as two states.
    expect(monitored.querySelector('.series-card-badge')).toBeNull();

    cleanup();

    renderCard({ monitored: false });
    const offToggle = screen.getByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' });
    expect(offToggle.getAttribute('aria-pressed')).toBe('false');
    expect(offToggle.querySelector('svg')?.getAttribute('fill')).toBe('none');
    // T-H4 moved the idle glyph off `--ui-text-3`, which only cleared 1.6:1 on the cover chip.
    expect(offToggle.getAttribute('style')).toContain('--muted');

    cleanup();

    // The list row has no cover corner to overlay, so the same button rides its action slot: one
    // mechanism in both shapes, and no `Switch` left anywhere on the card.
    const { container: list } = renderCard({}, vi.fn(), 'list');
    expect(list.querySelector('.ui-item-cover-action')).toBeNull();
    const listMarker = screen.getByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' });
    expect(listMarker.getAttribute('aria-pressed')).toBe('true');
    expect(listMarker.closest('.ui-item-actions')).not.toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('spells the episode count short on the card line', () => {
    const { container } = renderCard();

    const meta = container.querySelector('.ui-item-meta');
    expect(meta?.textContent).toBe('TV · 2018 · 13 eps');
    expect(meta?.querySelectorAll('.ui-item-meta-sep')).toHaveLength(2);
  });

  it('renders layout="list" as a horizontal row with the mode marker in the actions slot', () => {
    const onOpenMode = vi.fn();
    const { container } = renderCard({}, onOpenMode, 'list');

    const root = container.querySelector('.ui-item');
    expect(root?.classList.contains('ui-item--start')).toBe(true);
    // A list row has no bordered footer band.
    expect(root?.querySelector('.ui-item-footer')).toBeNull();

    const marker = screen.getByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' });
    expect(marker.closest('.ui-item-actions')).not.toBeNull();
    expect(marker.closest('a')).toBeNull();

    fireEvent.click(marker);
    expect(onOpenMode).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }));
  });

  it('treats any non-list layout as the poster card', () => {
    const { container } = renderCard({}, vi.fn(), 'adaptive');

    const root = container.querySelector('.ui-item');
    // Only grid and list are offered by the screen; anything else keeps the poster shape.
    expect(root?.classList.contains('ui-item--top')).toBe(true);
    expect(root?.classList.contains('ui-item--poster')).toBe(true);

    const toggle = screen.getByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' });
    expect(toggle.closest('.ui-item-cover-action')).not.toBeNull();
    expect(toggle.closest('a')).toBeNull();
  });

  it('shows the countdown beside the meta line on an airing series', () => {
    // Fixed clock: the airing is three days, four hours and twelve minutes away.
    const now = Date.parse('2026-11-05T12:00:00.000Z');
    const nextEpisodeAt = new Date(now + (3 * 24 * 60 + 4 * 60 + 12) * 60_000).toISOString();

    const { container } = renderCard(
      { airingStatus: 'RELEASING', nextEpisodeNumber: 7, nextEpisodeAt },
      vi.fn(),
      'grid',
      now,
    );

    const countdown = container.querySelector('.series-card-countdown');
    expect(countdown).not.toBeNull();
    // T48's short form: days and hours, no minutes once the wait is days long.
    expect(countdown?.textContent).toBe('E07 em 3d 4h');
    // The `title` is the raw airing time, so the exact minute is one hover away.
    expect(countdown?.getAttribute('title')).toBe(nextEpisodeAt);
    // The meta label is untouched: the countdown is a sibling inside the same line.
    expect(container.querySelector('.ui-item-meta')?.textContent).toContain('TV · 2018 · 13 eps');
  });

  it('shows nothing to count down to on a finished series', () => {
    const { container } = renderCard(
      {
        airingStatus: 'FINISHED',
        nextEpisodeNumber: 7,
        nextEpisodeAt: '2026-12-01T12:00:00.000Z',
      },
      vi.fn(),
      'grid',
      Date.parse('2026-11-05T12:00:00.000Z'),
    );

    expect(container.querySelector('.series-card-countdown')).toBeNull();
  });

  it('wears the status tag with an icon: anunciado, em exibição, finalizado (T48)', () => {
    const cases: Array<[string, string, string]> = [
      ['NOT_YET_RELEASED', 'anunciado', 'anunciado'],
      ['RELEASING', 'em exibição', 'em-exibicao'],
      ['FINISHED', 'finalizado', 'finalizado'],
    ];

    for (const [status, label, key] of cases) {
      const { container } = renderCard({ airingStatus: status });
      const tag = container.querySelector('.series-card-status');
      expect(tag).not.toBeNull();
      expect(tag?.textContent).toBe(label);
      expect(tag?.getAttribute('data-status')).toBe(key);
      // The icon is part of the tag, not a second decorative glyph.
      expect(tag?.querySelector('svg')).not.toBeNull();
      cleanup();
    }

    // An unknown/legacy row makes no claim at all.
    const { container } = renderCard({ airingStatus: null });
    expect(container.querySelector('.series-card-status')).toBeNull();
    // The extra AniList states keep their honest names instead of borrowing one of the three.
    expect(seriesStatusTag({ ...series, airingStatus: 'CANCELLED' })?.label).toBe('cancelado');
    expect(seriesStatusTag({ ...series, airingStatus: 'HIATUS' })?.label).toBe('em hiato');
  });

  it('counts down to the premiere of an announced series (T48)', () => {
    const now = Date.parse('2026-11-05T12:00:00.000Z');
    // 12 minutes: the other short format the spec names.
    const premiereAt = new Date(now + 12 * 60_000).toISOString();

    const { container } = renderCard(announced(premiereAt), vi.fn(), 'grid', now);

    expect(container.querySelector('.series-card-countdown')?.textContent).toBe('Estreia em 12min');
    // The exact premiere instant stays one hover away, like the airing countdown's.
    expect(container.querySelector('.series-card-countdown')?.getAttribute('title')).toBe(
      premiereAt,
    );
    expect(container.querySelector('.series-card-status')?.textContent).toBe('anunciado');
  });

  it('keeps only the tag when AniList has not dated the premiere', () => {
    // The other answer the api can give for an announced row: no scheduled episode yet, so the
    // countdown would need a date that does not exist. The card must not invent one.
    const { container } = renderCard(
      announced(null),
      vi.fn(),
      'grid',
      Date.parse('2026-11-05T12:00:00.000Z'),
    );

    expect(container.querySelector('.series-card-countdown')).toBeNull();
    expect(container.querySelector('.series-card-status')?.textContent).toBe('anunciado');
  });

  it('drops the minutes once the countdown passes a day, and keeps hours under one', () => {
    // 3d 4h 12min → `3d 4h`; 4h 12min → `4h 12min`; 12min → `12min`.
    expect(remainingLabel(((3 * 24 + 4) * 60 + 12) * 60_000)).toBe('3d 4h');
    expect(remainingLabel((4 * 60 + 12) * 60_000)).toBe('4h 12min');
    expect(remainingLabel(12 * 60_000)).toBe('12min');
    expect(remainingLabel(45_000)).toBe('1min');
  });

  it('clamps the countdown at zero with "agora" once the airing time passed', () => {
    const now = Date.parse('2026-11-05T12:00:00.000Z');

    const { container } = renderCard(
      {
        airingStatus: 'RELEASING',
        nextEpisodeNumber: 7,
        nextEpisodeAt: '2026-11-05T11:59:30.000Z',
      },
      vi.fn(),
      'grid',
      now,
    );

    expect(container.querySelector('.series-card-countdown')?.textContent).toBe('E07 agora');
  });

  it('opens the episode menu from the card action menu without navigating (T49)', async () => {
    stubDetail({
      ...series,
      episodes: [episode(1, { hasFile: true }), episode(3, { hasFile: false })],
      relations: [],
    });

    const { container } = render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route
            path="/"
            element={
              <SeriesCard
                series={series}
                onOpenMode={vi.fn()}
                onRemove={vi.fn()}
                onLibraryChanged={vi.fn()}
              />
            }
          />
          <Route path="/series/:id" element={<div>detalhe da série</div>} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Ações de Yagate Kimi ni Naru' }));
    const menu = screen.getByRole('menu', { name: 'Ações de Yagate Kimi ni Naru' });
    expect(within(menu).getByRole('menuitem', { name: 'Remover da biblioteca' })).toBeTruthy();

    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Episódios' }));

    const dialog = await screen.findByRole('dialog', {
      name: 'Episódios de Yagate Kimi ni Naru',
    });
    // The api's episode list is the source; the label is the one the whole library uses.
    expect(await within(dialog).findByText('T1 · EP03')).toBeTruthy();
    // The already-imported episode has nothing to download.
    expect(
      (within(dialog).getByRole('button', { name: 'Baixar T1 · EP01' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    // A dialog, never a route change: the poster's title still points at the detail page.
    expect(container.textContent).not.toContain('detalhe da série');
  });
});

/**
 * T-H4: the desktop home is a 6-column wall, so the card's text column has to start every row at
 * the same height. Two things broke that on a light cover and a long romaji: the title block grew
 * with the title (pushing its own status and meta lines down) and the cover controls relied on a
 * translucent dark backing that vanished over white artwork.
 */
describe('the card as a cell of the desktop wall (T-H4)', () => {
  it('reserves the same two-line title block for a one-line and a wrapping title', () => {
    // Two neighbours of the same row: a short title and a romaji long enough to wrap twice.
    render(
      <MemoryRouter initialEntries={['/']}>
        <SeriesCard series={{ ...series, id: 1, titleRomaji: 'Bleach' }} onOpenMode={vi.fn()} />
        <SeriesCard
          series={{ ...series, id: 2, titleRomaji: 'Shingeki no Kyojin Zenpen: Guren no Yumiya' }}
          onOpenMode={vi.fn()}
        />
      </MemoryRouter>,
    );

    const blocks = Array.from(document.querySelectorAll<HTMLElement>('.series-card-title'));
    expect(blocks).toHaveLength(2);

    // The block owns the box: two lines of the title's own 1.3 line-height is the reserved height,
    // whatever the title actually needs, and the third line is clamped away.
    for (const block of blocks) {
      expect(block.style.minHeight).toBe('2.6em');
      expect(block.style.lineHeight).toBe('1.3');
      expect(block.style.display).toBe('-webkit-box');
      expect(block.style.getPropertyValue('-webkit-line-clamp')).toBe('2');
      expect(block.style.getPropertyValue('line-clamp')).toBe('2');
      expect(block.style.overflow).toBe('hidden');
    }
    // Same declared height and same clamp on both cards, so the status tag that follows starts at
    // the same y in the row.
    expect(blocks.map((block) => block.style.minHeight)).toEqual(['2.6em', '2.6em']);
    expect(blocks.map((block) => block.style.getPropertyValue('-webkit-line-clamp'))).toEqual([
      '2',
      '2',
    ]);
  });

  it('keeps the reserved block out of the list row, which is one line by design', () => {
    const { container } = renderCard({}, vi.fn(), 'list');

    // A horizontal row has no grid to align to; reserving a second line there only adds air, so the
    // title reaches the kit as the plain string it always was.
    expect(container.querySelector('.series-card-title')).toBeNull();
  });

  it('backs the cover controls with an opaque token surface so a light cover cannot wash them out', () => {
    // The bench case: white artwork under a `glass` button left the glyph at 1.6:1. The chip is the
    // card surface and its border — no invented colour, no fixed hex.
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route
            path="/"
            element={<SeriesCard series={series} onOpenMode={vi.fn()} onRemove={vi.fn()} />}
          />
        </Routes>
      </MemoryRouter>,
    );

    const marker = screen.getByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' });
    const menu = screen.getByRole('button', { name: 'Ações de Yagate Kimi ni Naru' });

    for (const control of [marker, menu]) {
      // Both controls sit on the cover corner, so both carry the same chip.
      expect(control.closest('.ui-item-cover-action')).not.toBeNull();
      const style = control.getAttribute('style') ?? '';
      expect(style).toContain('background: var(--surface)');
      expect(style).toContain('border: 1px solid var(--ui-border)');
      // Nothing hard-coded: a literal colour would drift from the palette.
      expect(style).not.toMatch(/#[0-9a-f]{3,8}/i);
    }

    // The monitored glyph keeps its accent, the idle one steps up from `--ui-text-3` (1.6:1 on the
    // chip) to `--muted`, which clears 4.5:1 on `--surface`.
    expect(marker.getAttribute('style')).toContain('color: var(--ui-accent)');
    cleanup();
    render(
      <MemoryRouter initialEntries={['/']}>
        <SeriesCard series={{ ...series, monitored: false }} onOpenMode={vi.fn()} />
      </MemoryRouter>,
    );
    expect(
      screen.getByRole('button', { name: 'Monitorar Yagate Kimi ni Naru' }).getAttribute('style'),
    ).toContain('color: var(--muted)');
  });
});

describe('the card episode helpers (T49)', () => {
  it('names what an episode already has before offering a download', () => {
    expect(episodeAvailability(episode(1, { hasFile: true }))).toBe('Já está na biblioteca');
    expect(episodeAvailability(episode(2, { hasFile: false }))).toBe('Pronto para baixar');
    expect(
      episodeAvailability({
        ...episode(2, { hasFile: false }),
        aired: false,
      }),
    ).toBe('Ainda não foi ao ar');
    expect(
      episodeAvailability({
        ...episode(2, { hasFile: false }),
        download: {
          queueItemId: 'queue-1',
          state: 'queued',
          infoHash: null,
          phase: 'queued',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
      }),
    ).toBe('Na fila de downloads');
    // A terminal row is not a queue: the label names what actually happened to the last attempt.
    expect(
      episodeAvailability({
        ...episode(2, { hasFile: false }),
        download: {
          queueItemId: 'queue-1',
          state: 'cancelled',
          infoHash: null,
          phase: 'cancelled',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
      }),
    ).toBe('O último download foi cancelado');
    expect(
      episodeAvailability({
        ...episode(2, { hasFile: false }),
        download: {
          queueItemId: 'queue-1',
          state: 'failed',
          infoHash: null,
          phase: 'failed',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
      }),
    ).toBe('O último download falhou');
    // T53: `imported` is settled too — the row that placed the file stays behind after the user
    // deletes it, so "Na fila de downloads" painted a deleted episode as busy forever.
    expect(
      episodeAvailability({
        ...episode(2, { hasFile: false }),
        download: {
          queueItemId: 'queue-1',
          state: 'imported',
          infoHash: null,
          phase: 'imported',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
      }),
    ).toBe('Pronto para baixar');
    expect(
      episodeAvailability({
        ...episode(2, { hasFile: false }),
        download: {
          queueItemId: 'queue-1',
          state: 'importing',
          infoHash: null,
          phase: 'importing',
          prepareError: null,
          lastError: null,
          jumpedAt: null,
        },
      }),
    ).toBe('Importando o arquivo');
  });

  it('opens the episode itself when the api gave it an id, else the queue row it queued', () => {
    const playback = {
      enabled: true,
      mode: 'live',
      hash: 'abc',
      file_index: 0,
      title: '',
      hls_url: null,
      playerUrl: null,
      playerBaseUrl: '',
      playerToken: '',
      subtitle: { state: 'none', source: 'none', translated: false, track: null },
    } as PlaybackDTO;

    expect(
      episodePlaybackTarget(series, episode(3, { hasFile: false }), {
        queueItemId: 'queue-1',
        state: 'downloading',
        playback,
      }),
    ).toEqual({ kind: 'episode', id: 3, title: 'Yagate Kimi ni Naru · T1 · EP03' });

    expect(
      episodePlaybackTarget(
        series,
        { ...episode(3, { hasFile: false }), id: null, synthetic: true },
        { queueItemId: 'queue-1', state: 'downloading', playback },
      ),
    ).toEqual({ kind: 'queue', id: 'queue-1', title: 'Yagate Kimi ni Naru · T1 · EP03' });

    expect(
      episodePlaybackTarget(
        series,
        { ...episode(3, { hasFile: false }), id: null, synthetic: true },
        { queueItemId: null, state: 'downloading', playback },
      ),
    ).toBeNull();
  });
});
