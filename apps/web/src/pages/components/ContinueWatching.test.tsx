import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContinueWatching } from './ContinueWatching';
import {
  continueEntryFor,
  compactRemaining,
  episodeTimes,
  playedPercent,
} from './continue-watching/progress';
import type { EpisodeDTO, SeriesDTO, SeriesDetailDTO } from '../../api/types';

/**
 * T49 acceptance for "Continuar assistindo": the entry is the server's persisted progress (never
 * `localStorage`), it names the episode as `Temporada {season} · Episódio {number}`, an episode
 * whose file is gone never appears, and the click opens the player of **that** episode.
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
  coverImage: null,
  bannerImage: null,
  genres: [],
  description: null,
  descriptionPt: null,
  studios: [],
  averageScore: null,
  createdAt: '2026-10-30T03:00:00.000Z',
};

const episode = (
  number: number,
  {
    hasFile = true,
    position = 300,
    duration = 1000,
    watched = false,
    season = 1,
  }: {
    hasFile?: boolean;
    position?: number;
    duration?: number;
    watched?: boolean;
    season?: number;
  } = {},
): EpisodeDTO => ({
  id: number,
  seriesId: 7,
  season,
  number,
  title: null,
  airDate: null,
  monitored: true,
  hasFile,
  watched: false,
  thumbUrl: null,
  aired: true,
  file: null,
  status: hasFile ? 'imported' : 'ready',
  download: null,
  pack: null,
  synthetic: false,
  progress: { positionSeconds: position, durationSeconds: duration, watched },
});

const detail = (episodes: EpisodeDTO[]): SeriesDetailDTO => ({
  ...series,
  episodes,
  relations: [],
});

const jsonResponse = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

const playback = {
  enabled: true,
  mode: 'file',
  hash: null,
  file_index: null,
  title: 'Yagate Kimi ni Naru - 03',
  hls_url: null,
  playerUrl: null,
  playerBaseUrl: '',
  playerToken: '',
  subtitle: { state: 'ptbr', source: 'embedded' as const, translated: false, track: null },
};

/**
 * Answers the section's reads by URL and reports what it fetched, so each test states the answer
 * it cares about instead of restating the mock. Anything else is a test bug, not a silent 404.
 */
const stubFetch = (answers: Record<string, unknown>): string[] => {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (!(url in answers)) return Promise.reject(new Error(`unexpected request: ${url}`));
      return Promise.resolve(jsonResponse(answers[url]));
    }),
  );
  return calls;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('continueEntryFor', () => {
  it('picks the last episode with progress, not watched, still in the library', () => {
    const entry = continueEntryFor(
      series,
      detail([
        episode(1, { position: 900, watched: true }),
        episode(3, { position: 420 }),
        episode(4, { position: 800, watched: true }),
        episode(5, { hasFile: false, position: 200 }),
      ]),
    );

    expect(entry?.episode.number).toBe(3);
    expect(entry?.progress.positionSeconds).toBe(420);
  });

  it('answers null when there is nothing to resume', () => {
    expect(continueEntryFor(series, detail([episode(1, { watched: true })]))).toBeNull();
    expect(continueEntryFor(series, detail([episode(1, { hasFile: false })]))).toBeNull();
    // Another season is another tracked item (T9.15); it is never this series' resume point.
    expect(continueEntryFor(series, detail([episode(1, { season: 2 })]))).toBeNull();
  });

  it('derives the played percentage from the server numbers, clamped', () => {
    expect(playedPercent({ positionSeconds: 420, durationSeconds: 1000 })).toBe(42);
    expect(playedPercent({ positionSeconds: 0, durationSeconds: 1000 })).toBe(0);
    expect(playedPercent({ positionSeconds: 2000, durationSeconds: 1000 })).toBe(100);
    expect(playedPercent({ positionSeconds: 10, durationSeconds: 0 })).toBe(0);
  });
});

describe('episodeTimes', () => {
  it('prints the clock and the whole minutes left from the server seconds', () => {
    // 12:52 of 24:29 is the plan's own example: 697 s left, rounded up to 12 min.
    expect(episodeTimes({ positionSeconds: 772, durationSeconds: 1469 })).toEqual({
      elapsed: '12:52',
      total: '24:29',
      remaining: '12 min restantes',
    });
    // Past the hour the clock grows a field instead of printing `63:05`.
    expect(episodeTimes({ positionSeconds: 3785, durationSeconds: 5400 })).toEqual({
      elapsed: '1:03:05',
      total: '1:30:00',
      remaining: '27 min restantes',
    });
    // A row stored past its own end clamps instead of printing a negative countdown.
    expect(episodeTimes({ positionSeconds: 1500, durationSeconds: 1469 })).toEqual({
      elapsed: '24:29',
      total: '24:29',
      remaining: 'no fim do episódio',
    });
  });

  it('never invents a duration the player did not report', () => {
    expect(episodeTimes({ positionSeconds: 0, durationSeconds: 0 })).toBeNull();
    expect(episodeTimes({ positionSeconds: 120, durationSeconds: 0 })).toBeNull();
    expect(episodeTimes({ positionSeconds: Number.NaN, durationSeconds: 1469 })).toBeNull();
  });
});

describe('compactRemaining', () => {
  it('drops the sentence tail and nothing else', () => {
    // What the card prints when 100 px of sentence does not fit: the same fact, minus the explaining.
    expect(compactRemaining('25 min restantes')).toBe('25 min');
    expect(compactRemaining('1 min restante')).toBe('1 min');
    expect(compactRemaining('menos de 1 min restante')).toBe('menos de 1 min');
    // A label that is already short keeps every word: there is no tail to give up.
    expect(compactRemaining('no fim do episódio')).toBe('no fim do episódio');
  });
});

describe('ContinueWatching', () => {
  it('titles the strip at the section scale: 18px, 700', async () => {
    stubFetch({ '/api/v1/series/7': detail([episode(3)]) });

    render(<ContinueWatching series={[series]} />);

    const heading = await screen.findByRole('heading', { name: 'Continuar assistindo', level: 2 });
    expect(heading.style.fontSize).toBe('18px');
    expect(heading.style.fontWeight).toBe('700');
  });

  it('reads each series, shows EP + progress and opens that episode in the player', async () => {
    const calls = stubFetch({
      '/api/v1/series/7': detail([episode(3)]),
      '/api/v1/series/9': { ...detail([episode(1, { position: 100 })]), id: 9 },
      '/api/v1/episodes/3/playback': playback,
    });

    render(
      <ContinueWatching series={[series, { ...series, id: 9, titleRomaji: 'Outra Série' }]} />,
    );

    const section = await screen.findByRole('region', { name: 'Continuar assistindo' });
    expect(within(section).getByText('Temporada 1 · Episódio 3')).toBeTruthy();
    expect(within(section).getByText('5:00 de 16:40')).toBeTruthy();
    expect(within(section).getByText('12 min restantes')).toBeTruthy();

    fireEvent.click(
      within(section).getByRole('button', {
        name: 'Continuar assistindo Yagate Kimi ni Naru Temporada 1 · Episódio 3',
      }),
    );

    expect(await screen.findByText('Yagate Kimi ni Naru - 03')).toBeTruthy();
    expect(calls).toContain('/api/v1/episodes/3/playback');
  });

  it('fills the primary action as Retomar on a started episode and plays it', async () => {
    const calls = stubFetch({
      '/api/v1/series/7': detail([episode(3, { position: 772, duration: 1469 })]),
      '/api/v1/episodes/3/playback': playback,
    });

    render(<ContinueWatching series={[series]} />);

    const section = await screen.findByRole('region', { name: 'Continuar assistindo' });
    expect(within(section).getByText('12:52 de 24:29')).toBeTruthy();
    expect(within(section).getByText('12 min restantes')).toBeTruthy();

    const cta = within(section).getByRole('button', {
      name: 'Retomar Yagate Kimi ni Naru Temporada 1 · Episódio 3',
    });
    expect(cta.className).toContain('ui-button--primary');

    fireEvent.click(cta);
    expect(await screen.findByText('Yagate Kimi ni Naru - 03')).toBeTruthy();
    expect(calls).toContain('/api/v1/episodes/3/playback');
  });

  it('offers Começar as the outline action when nothing has played yet', async () => {
    stubFetch({
      '/api/v1/series/7': detail([episode(3, { position: 0, duration: 1422 })]),
    });

    render(<ContinueWatching series={[series]} />);

    const section = await screen.findByRole('region', { name: 'Continuar assistindo' });
    expect(within(section).getByText('0:00 de 23:42')).toBeTruthy();
    expect(within(section).getByText('24 min restantes')).toBeTruthy();

    const cta = within(section).getByRole('button', {
      name: 'Começar Yagate Kimi ni Naru Temporada 1 · Episódio 3',
    });
    expect(cta.className).toContain('ui-button--secondary');
    expect(within(section).queryByText(/NaN|Infinity|undefined/)).toBeNull();
  });

  it('keeps a card whose progress was never measured, without a clock to lie about', async () => {
    stubFetch({
      '/api/v1/series/7': detail([episode(3, { position: 0, duration: 0 })]),
    });

    render(<ContinueWatching series={[series]} />);

    const section = await screen.findByRole('region', { name: 'Continuar assistindo' });
    expect(within(section).getByText('Yagate Kimi ni Naru')).toBeTruthy();
    expect(
      within(section).getByRole('button', {
        name: 'Começar Yagate Kimi ni Naru Temporada 1 · Episódio 3',
      }).className,
    ).toContain('ui-button--secondary');
    expect(within(section).queryByTestId('continue-status-dot')).toBeNull();
    expect(within(section).queryByText(/ de /)).toBeNull();
    expect(within(section).queryByText(/restante/)).toBeNull();
  });

  it('paints nothing when no series has a resumable episode', async () => {
    stubFetch({
      '/api/v1/series/7': detail([episode(1, { watched: true })]),
    });

    render(<ContinueWatching series={[series]} />);

    await waitFor(() => expect(document.querySelector('ul')).toBeNull());
    expect(screen.queryByRole('region', { name: 'Continuar assistindo' })).toBeNull();
  });

  it('keeps the other series when one of the episode reads fails', async () => {
    // Series 9 is absent from the answers: its read rejects, and only that card goes missing.
    stubFetch({
      '/api/v1/series/7': detail([episode(3)]),
    });

    render(
      <ContinueWatching series={[series, { ...series, id: 9, titleRomaji: 'Outra Série' }]} />,
    );

    const section = await screen.findByRole('region', { name: 'Continuar assistindo' });
    expect(within(section).getByText('Yagate Kimi ni Naru')).toBeTruthy();
    expect(within(section).queryByText('Outra Série')).toBeNull();
  });
});

/**
 * The card's chrome against the approved mockup (H7): the status dot, the season and episode
 * spelled out, and the accent highlight that follows the first entry of the list.
 */
describe('ContinueWatching card chrome', () => {
  it('names the episode in full on the resume card: Temporada 4 · Episódio 5', async () => {
    stubFetch({
      '/api/v1/series/7': detail([episode(5, { season: 4 })]),
    });

    render(<ContinueWatching series={[{ ...series, season: 4 }]} />);

    const section = await screen.findByRole('region', { name: 'Continuar assistindo' });
    expect(within(section).getByText('Temporada 4 · Episódio 5')).toBeTruthy();
    expect(within(section).queryByText('T4 · EP05')).toBeNull();
    expect(
      within(section).getByRole('button', {
        name: 'Retomar Yagate Kimi ni Naru Temporada 4 · Episódio 5',
      }),
    ).toBeTruthy();
  });

  it('writes Temporada 1 · Episódio 1 without pluralising the numbering', async () => {
    stubFetch({ '/api/v1/series/7': detail([episode(1)]) });

    render(<ContinueWatching series={[series]} />);

    const section = await screen.findByRole('region', { name: 'Continuar assistindo' });
    expect(within(section).getByText('Temporada 1 · Episódio 1')).toBeTruthy();
    expect(within(section).queryByText(/Temporadas|Episódios/)).toBeNull();
  });

  it('marks a series still on air with the accent dot and "em exibição"', async () => {
    stubFetch({ '/api/v1/series/7': detail([episode(3)]) });

    render(<ContinueWatching series={[{ ...series, airingStatus: 'RELEASING' }]} />);

    const section = await screen.findByRole('region', { name: 'Continuar assistindo' });
    expect(within(section).getByText('em exibição')).toBeTruthy();
    expect(
      within(section).getByTestId('continue-status-dot').getAttribute('style') ?? '',
    ).toContain('var(--accent)');
  });

  it('marks a finished series with the muted dot and "finalizado"', async () => {
    stubFetch({ '/api/v1/series/7': detail([episode(3)]) });

    render(<ContinueWatching series={[{ ...series, airingStatus: 'FINISHED' }]} />);

    const section = await screen.findByRole('region', { name: 'Continuar assistindo' });
    expect(within(section).getByText('finalizado')).toBeTruthy();
    expect(
      within(section).getByTestId('continue-status-dot').getAttribute('style') ?? '',
    ).toContain('var(--muted)');
  });

  it('outlines the first card of the list with the accent and a lighter surface', async () => {
    stubFetch({
      '/api/v1/series/7': detail([episode(3)]),
      '/api/v1/series/9': { ...detail([episode(1)]), id: 9 },
    });

    render(
      <ContinueWatching series={[series, { ...series, id: 9, titleRomaji: 'Outra Série' }]} />,
    );

    const section = await screen.findByRole('region', { name: 'Continuar assistindo' });
    const styles = within(section)
      .getAllByRole('article')
      .map((card) => card.getAttribute('style') ?? '');
    expect(styles[0]).toContain('var(--accent)');
    expect(styles[0]).toContain('var(--ui-surface-2)');
    expect(styles[1]).toContain('var(--ui-border)');
    expect(styles[1]).not.toContain('var(--accent)');
  });

  it('moves the highlight with the list order, never with the airing status', async () => {
    stubFetch({
      '/api/v1/series/7': detail([episode(3)]),
      '/api/v1/series/9': { ...detail([episode(1)]), id: 9 },
    });

    const newest = { ...series, id: 9, titleRomaji: 'Outra Série', airingStatus: 'FINISHED' };
    render(<ContinueWatching series={[newest, series]} />);

    const section = await screen.findByRole('region', { name: 'Continuar assistindo' });
    const cards = within(section).getAllByRole('article');
    const labels = cards.map((card) => card.getAttribute('aria-label'));
    expect(labels[0]).toBe('Outra Série Temporada 1 · Episódio 1');
    expect(cards[0]?.getAttribute('style') ?? '').toContain('var(--accent)');
    expect(cards[1]?.getAttribute('style') ?? '').not.toContain('var(--accent)');
  });
});

/**
 * The shelf's geometry against the approved 1280×800 mockup (H8): the two cards fill the row as
 * 59/41, both stand 144 tall, and the cover bleeds from the card's own left edge instead of
 * floating inside a padded box. Asserted on the declared style and on the DOM shape — the shape a
 * browser would lay out — never on a measured pixel.
 */
describe('ContinueWatching card geometry', () => {
  const shelf = async (): Promise<HTMLElement[]> => {
    stubFetch({
      '/api/v1/series/7': detail([episode(3)]),
      '/api/v1/series/9': { ...detail([episode(1)]), id: 9 },
    });

    render(
      <ContinueWatching series={[series, { ...series, id: 9, titleRomaji: 'Outra Série' }]} />,
    );

    const section = await screen.findByRole('region', { name: 'Continuar assistindo' });
    return within(section).getAllByRole('article');
  };

  it('fills the row as 59/41 with the first card wider', async () => {
    const [lead, rest] = await shelf();
    const leadSlot = lead!.parentElement as HTMLElement;
    const restSlot = rest!.parentElement as HTMLElement;

    expect(leadSlot.getAttribute('style') ?? '').toContain('flex: 59 1 0px');
    expect(restSlot.getAttribute('style') ?? '').toContain('flex: 41 1 0px');
    expect(leadSlot.getAttribute('style') ?? '').toContain('min-width: 0');
  });

  it('stands 144 tall, no more and no less', async () => {
    const [lead, rest] = await shelf();

    expect(lead!.getAttribute('style') ?? '').toContain('height: 144px');
    expect(rest!.getAttribute('style') ?? '').toContain('height: 144px');
    // The card stretches to its slot, so the pair really touches both ends of the row.
    expect(lead!.getAttribute('style') ?? '').toContain('flex: 1');
    // The card clips its own rounded corner instead of padding the cover away from it.
    expect(lead!.getAttribute('style') ?? '').toContain('overflow: hidden');
  });

  it('bleeds the cover: 96 wide, the card height, first child of the card', async () => {
    const [lead] = await shelf();
    const cover = lead!.querySelector('[data-testid="continue-cover"]');

    expect(lead!.firstElementChild).toBe(cover);
    expect(cover?.getAttribute('style') ?? '').toContain('width: 96px');
    expect(cover?.getAttribute('style') ?? '').toContain('height: 100%');
  });

  it('opens the column with the status, then the title, then the episode', async () => {
    stubFetch({ '/api/v1/series/7': detail([episode(4, { position: 772, duration: 1469 })]) });

    render(<ContinueWatching series={[{ ...series, airingStatus: 'RELEASING' }]} />);

    const section = await screen.findByRole('region', { name: 'Continuar assistindo' });
    const card = within(section).getAllByRole('article')[0]!;
    const status = within(card).getByText('em exibição');
    const title = within(card).getByText('Yagate Kimi ni Naru');
    const episodeLine = within(card).getByText('Temporada 1 · Episódio 4');

    expect(status.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      title.compareDocumentPosition(episodeLine) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('keeps the clock, the minutes left and the CTA on one closing row', async () => {
    stubFetch({ '/api/v1/series/7': detail([episode(4, { position: 772, duration: 1469 })]) });

    render(<ContinueWatching series={[series]} />);

    const section = await screen.findByRole('region', { name: 'Continuar assistindo' });
    const card = within(section).getAllByRole('article')[0]!;
    const cta = within(card).getByRole('button', {
      name: 'Retomar Yagate Kimi ni Naru Temporada 1 · Episódio 4',
    });
    const foot = cta.parentElement as HTMLElement;

    expect(foot.getAttribute('style') ?? '').toContain('display: flex');
    expect(foot.contains(within(card).getByText('12:52 de 24:29'))).toBe(true);
    expect(foot.contains(within(card).getByText('12 min restantes'))).toBe(true);
    expect(foot.lastElementChild).toBe(cta);
  });
});

/**
 * The meta line's priority order, as far as jsdom can see it (T49 follow-up).
 *
 * The bug — the clock painted as `0.` at 1280 — is a layout fact and lives in
 * `tests/visual/continue-watching-time.spec.ts`, where Chromium measures `scrollWidth` against
 * `clientWidth`. What jsdom *can* pin is the declaration that makes the fix: the clock refuses to
 * shrink, the minutes are the item that gives way, and the card's own width — not the viewport's —
 * selects which wording is painted.
 */
describe('ContinueWatching meta line priorities', () => {
  const cardOf = async (): Promise<{
    card: HTMLElement;
    clock: HTMLElement;
    left: HTMLElement;
  }> => {
    stubFetch({ '/api/v1/series/7': detail([episode(4, { position: 772, duration: 1469 })]) });

    render(<ContinueWatching series={[series]} />);

    const section = await screen.findByRole('region', { name: 'Continuar assistindo' });
    const card = within(section).getAllByRole('article')[0] as HTMLElement;
    const clock = within(card).getByText('12:52 de 24:29').parentElement as HTMLElement;
    const left = within(card).getByText('12 min restantes').parentElement as HTMLElement;
    return { card, clock, left };
  };

  it('never lets the clock shrink: it is the number, not the wording', async () => {
    const { clock } = await cardOf();

    expect(clock.getAttribute('style') ?? '').toContain('flex-shrink: 0');
    // A cut clock is a wrong clock, so there is no ellipsis on it either.
    expect(clock.getAttribute('style') ?? '').not.toContain('text-overflow');
  });

  it('lets the minutes left cede: the only derived text on the line', async () => {
    const { left } = await cardOf();
    const style = left.getAttribute('style') ?? '';

    expect(style).toContain('min-width: 0');
    expect(style).toContain('text-overflow: ellipsis');
  });

  it('carries both wordings of the clock and of the minutes, for the paint to choose', async () => {
    const { card } = await cardOf();

    // The full forms and the compact ones, one of each per line: the choice is the stylesheet's.
    expect(within(card).getByText('12:52 de 24:29', { selector: '.cw-clock-full' })).toBeTruthy();
    expect(within(card).getByText('12:52', { selector: '.cw-clock-compact' })).toBeTruthy();
    expect(
      within(card).getByText('12 min restantes', { selector: '.cw-remaining-full' }),
    ).toBeTruthy();
    expect(within(card).getByText('12 min', { selector: '.cw-remaining-compact' })).toBeTruthy();
  });
});

/**
 * The cascade itself, read from the shipped stylesheet.
 *
 * The thresholds are measurements (75.8 px of clock + 100 px of sentence + 74 px of button + 20 px of
 * gaps against the card's own column), so the numbers are the contract: a card 400 px wide holds the
 * sentence, 340 px holds it without its tail, and below that the clock stays alone with the action.
 * The widths are asserted here because a stray edit that moves one of them would silently re-open the
 * bug at a viewport nobody prints.
 */
describe('ContinueWatching meta line stylesheet', () => {
  const CSS_PATH = [
    'src/pages/components/continue-watching/ContinueWatchingCard.css',
    'apps/web/src/pages/components/continue-watching/ContinueWatchingCard.css',
  ]
    .map((relative) => resolve(process.cwd(), relative))
    .find((candidate) => existsSync(candidate));

  const css = (): string => (CSS_PATH === undefined ? '' : readFileSync(CSS_PATH, 'utf8'));

  it('measures the card, not the window: the container is the card itself', () => {
    expect(css()).toContain('container-type: inline-size');
  });

  it('hides both compact wordings by default and swaps the minutes from 400 px down', () => {
    // Default: the wide card paints the server's own sentences, never both at once.
    expect(css()).toMatch(/\.cw-remaining-compact,\s*\.cw-clock-compact \{\s*display: none;/);
    expect(css()).toContain(
      '@container cw-card (max-width: 399px) {\n  .cw-remaining-full {\n    display: none;',
    );
  });

  it('drops the clock total before the minutes, and the minutes last', () => {
    expect(css()).toContain(
      '@container cw-card (max-width: 339px) {\n  .cw-clock-full {\n    display: none;',
    );
    expect(css()).toMatch(/@container cw-card \(max-width: 300px\) \{[\s\S]*?\.cw-remaining \{/);
  });
});
