import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { indexProgress, parseProgressEnvelope } from '../../api/queueStream';
import type { TransferVerdict } from '../../api/transfer';
import { transferForEpisode } from '../../api/transferJoin';
import { progressFixture } from './episodeProgressFixture';
import type { ProgressFixture } from './episodeProgressFixture';
import { EpisodeCard } from './EpisodeCard';
import type { EpisodeCardFocus, EpisodeCardHandlers } from './EpisodeCard';
import type { EpisodeCardAction } from './actions';
import { failureCopy } from './copy';
import { episodeDisplay } from './display';
import type { EpisodeDisplay } from './display';
import { episodeRow } from './row';
import type { EpisodeCardState } from './state';
import type { TvEpisode } from '../tvSeriesApi';

/**
 * Render acceptance for the presentational card: for every kind of the union, which controls exist,
 * what their accessible names are, whether they are enabled, and what the card says when there is
 * no control at all.
 *
 * The invariant of §2.2 is asserted for the whole union in one place — a card that renders neither
 * a control nor a reason is the defect that put seven rows of the live screen at zero buttons.
 *
 * The suite asserts through the DOM API (this workspace carries no `jest-dom` matchers): the
 * accessible name via `getByRole`, the rest via `getAttribute`/`textContent`/`disabled`.
 *
 * Since T83 the still skin takes one `EpisodeDisplay` (`display.ts`) plus the ring's markers
 * (`focus`): the words are no longer eighteen loose props, and this suite asserts both halves —
 * that the card paints what the display says, and that the display is the only place a sentence is
 * decided.
 */

afterEach(cleanup);

const TITLE = 'S04E01 · O primeiro dia';

/** Bytes really moving: the only shape that may say "Baixando" anywhere on the card. */
const MOVING_CARD: EpisodeCardState = {
  kind: 'downloading',
  percent: 42,
  cancelable: true,
  playable: true,
  transfer: { kind: 'moving', percent: 42 },
};

const handlers = (): EpisodeCardHandlers => ({
  play: vi.fn(),
  download: vi.fn(),
  cancel: vi.fn(),
  delete: vi.fn(),
  info: vi.fn(),
  retry: vi.fn(),
  monitor: vi.fn(),
});

const state = (kind: EpisodeCardState['kind']): EpisodeCardState => {
  switch (kind) {
    case 'upcoming':
      return { kind: 'upcoming', airDate: null, note: 'Em breve', monitored: false };
    case 'unavailable':
      return { kind: 'unavailable', reason: 'no_release' };
    case 'missing':
      return { kind: 'missing' };
    case 'unanswered':
      return { kind: 'unanswered' };
    case 'preparing':
      return { kind: 'preparing', playable: false };
    case 'downloading':
      return MOVING_CARD;
    case 'downloaded':
      return { kind: 'downloaded' };
    case 'removing':
      return { kind: 'removing', undoOpen: true, busy: false };
    case 'failed':
      return { kind: 'failed', reason: 'player_unavailable', retryable: true };
  }
};

const renderCard = (
  cardState: EpisodeCardState,
  cardHandlers: EpisodeCardHandlers = handlers(),
): HTMLElement => {
  const { container } = render(
    <EpisodeCard state={cardState} title={TITLE} handlers={cardHandlers} />,
  );
  const card = container.querySelector<HTMLElement>('[data-episode-state]');
  if (card === null) throw new Error('the card did not render');
  return card;
};

const actionButtons = (card: HTMLElement): HTMLButtonElement[] =>
  Array.from(card.querySelectorAll<HTMLButtonElement>('button[data-action]'));

const actionsRendered = (card: HTMLElement): (string | null)[] =>
  actionButtons(card).map((button) => button.getAttribute('data-action'));

const explanation = (card: HTMLElement): string =>
  card.querySelector('[data-episode-explanation]')?.textContent ?? '';

/** A button by its accessible name, as a screen reader on the sofa would find it. */
const button = (name: string): HTMLButtonElement => screen.getByRole('button', { name });

describe('what each kind puts on the card', () => {
  it('upcoming: the date and the monitoring toggle, and no play or download', () => {
    const card = renderCard({
      kind: 'upcoming',
      airDate: new Date(2026, 10, 27, 12, 0, 0).toISOString(),
      note: 'Em breve · 27/11',
      monitored: false,
    });
    expect(card.getAttribute('data-episode-state')).toBe('upcoming');
    expect(actionsRendered(card)).toEqual(['monitor']);
    expect(button(`Monitorar ${TITLE}`).disabled).toBe(false);
    expect(explanation(card)).toBe('Em breve · 27/11');
    expect(card.textContent).toContain(TITLE);
    // Once: the sentence carries `Em breve` and the card adds nothing to it (T83 §2).
    expect(explanation(card).match(/Em breve/g)).toHaveLength(1);
  });

  it('upcoming and monitored: the same corner offers to stop monitoring', () => {
    const card = renderCard({
      kind: 'upcoming',
      airDate: null,
      note: 'Em breve',
      monitored: true,
    });
    expect(actionsRendered(card)).toEqual(['monitor']);
    expect(button(`Parar de monitorar ${TITLE}`).disabled).toBe(false);
    expect(screen.queryByRole('button', { name: `Monitorar ${TITLE}` })).toBeNull();
  });

  it('unavailable: the reason, and no control', () => {
    const card = renderCard(state('unavailable'));
    expect(actionsRendered(card)).toEqual([]);
    expect(explanation(card)).toBe('Sem lançamento para baixar');
  });

  it('missing: exactly the download control, named after the episode', () => {
    const card = renderCard(state('missing'));
    expect(actionsRendered(card)).toEqual(['download']);
    const download = button(`Baixar ${TITLE}`);
    expect(download.disabled).toBe(false);
    expect(download.textContent).toBe('Baixar');
    expect(explanation(card)).toBe('Sem arquivo');
  });

  it('unanswered: spec 58 neutral verification row — retry + delete, no play, no pronto', () => {
    const card = renderCard(state('unanswered'));
    // Positivo: retry da verificação e exclusão do arquivo em disco.
    expect(actionsRendered(card)).toEqual(['retry', 'delete']);
    expect(explanation(card)).toBe('Ainda não verificado');
    // Negativo: sem play, sem sucesso, sem inventar falha do player.
    expect(actionsRendered(card)).not.toContain('play');
    expect(card.textContent).not.toContain('Pronto para assistir');
    expect(card.textContent).not.toMatch(/Falhou|player_unavailable/);
    expect(card.getAttribute('data-reason')).toBeNull();
  });

  it('preparing: cancel, with the note the api sent', () => {
    const card = renderCard({ kind: 'preparing', note: 'Preparando o player…', playable: false });
    expect(actionsRendered(card)).toEqual(['cancel']);
    expect(button(`Cancelar o download de ${TITLE}`).disabled).toBe(false);
    expect(explanation(card)).toBe('Preparando o player…');
  });

  it('preparing: says what it is doing even when the api sent no note', () => {
    const card = renderCard({ kind: 'preparing', playable: false });
    expect(explanation(card)).toBe('Aguardando o download começar…');
  });

  it('downloading: watch while it downloads, and cancel it', () => {
    const card = renderCard(MOVING_CARD);
    expect(actionsRendered(card)).toEqual(['play', 'cancel']);
    expect(button(`Assistir enquanto baixa ${TITLE} · 42%`).disabled).toBe(false);
    expect(button(`Cancelar o download de ${TITLE}`).disabled).toBe(false);
    expect(explanation(card)).toBe('Baixando 42%');
  });

  it('downloading: only play while the file is being placed', () => {
    const card = renderCard({
      kind: 'downloading',
      percent: 100,
      cancelable: false,
      playable: true,
      transfer: { kind: 'arrived', percent: 100 },
    });
    expect(actionsRendered(card)).toEqual(['play']);
    expect(explanation(card)).toBe('Download concluído · aguardando importação');
  });

  it('downloaded: play and the two-stage delete', () => {
    const card = renderCard(state('downloaded'));
    expect(actionsRendered(card)).toEqual(['play', 'delete']);
    expect(button(`Assistir ${TITLE}`).disabled).toBe(false);
    expect(button(`Excluir o arquivo de ${TITLE}`).disabled).toBe(false);
    expect(explanation(card)).toBe('Pronto para assistir');
  });

  it('downloaded: prints the progress the api already decided', () => {
    const card = renderCard({
      kind: 'downloaded',
      progress: { positionSeconds: 360, durationSeconds: 1440, watched: false },
    });
    expect(explanation(card)).toBe('25% assistido');

    const watched = renderCard({
      kind: 'downloaded',
      progress: { positionSeconds: 1440, durationSeconds: 1440, watched: true },
    });
    expect(explanation(watched)).toBe('Assistido');
    cleanup();
  });

  it('removing with the notice up: no control at all, and it says what happened', () => {
    const card = renderCard({ kind: 'removing', undoOpen: true, busy: false });
    // T85: the notice is information. There is no button to press on a row that already left.
    expect(actionsRendered(card)).toEqual([]);
    expect(explanation(card)).toBe('Removido · desfazer disponível');
  });

  it('removing while the delete is in flight: no control, a busy card and the reason', () => {
    const card = renderCard({ kind: 'removing', undoOpen: false, busy: true });
    expect(actionsRendered(card)).toEqual([]);
    expect(card.getAttribute('aria-busy')).toBe('true');
    expect(explanation(card)).toBe('Removendo o arquivo…');
  });

  it('failed and retryable: the info and the try-again that fixes it', () => {
    const card = renderCard({ kind: 'failed', reason: 'player_unavailable', retryable: true });
    // T85: the play control has nothing to open, so its slot carries the explanation; the download
    // control turned into the try-again, which is the same `POST …/watch`.
    expect(actionsRendered(card)).toEqual(['info', 'retry']);
    expect(button(`Por que ${TITLE} falhou`).disabled).toBe(false);
    expect(button(`Tentar de novo ${TITLE}`).disabled).toBe(false);
    // The viewer reads a sentence; the code only travels as an attribute (T83 §4).
    expect(explanation(card)).toBe(failureCopy('player_unavailable'));
    expect(explanation(card)).not.toContain('player_unavailable');
    expect(card.getAttribute('data-reason')).toBe('player_unavailable');
  });

  it('failed and not retryable: still exactly the info and the retry, never the trash', () => {
    const card = renderCard({ kind: 'failed', reason: 'player_refused', retryable: false });
    expect(actionsRendered(card)).toEqual(['info', 'retry']);
    expect(button(`Tentar de novo ${TITLE}`).disabled).toBe(false);
    expect(button(`Por que ${TITLE} falhou`).disabled).toBe(false);
    expect(screen.queryByRole('button', { name: `Excluir o arquivo de ${TITLE}` })).toBeNull();
    expect(screen.queryByRole('button', { name: `Baixar ${TITLE}` })).toBeNull();
    expect(explanation(card)).toBe(failureCopy('player_refused'));
  });
});

describe('the invariant of §2.2 — never a card with no control and no reason', () => {
  const kinds: EpisodeCardState['kind'][] = [
    'upcoming',
    'unavailable',
    'missing',
    'unanswered',
    'preparing',
    'downloading',
    'downloaded',
    'removing',
    'failed',
  ];

  it.each(kinds)('%s always explains itself, and usually also offers something', (kind) => {
    const card = renderCard(state(kind));
    const controls = actionButtons(card).length;
    const reason = explanation(card).trim();
    expect(reason.length).toBeGreaterThan(0);
    expect(controls + (reason.length > 0 ? 1 : 0)).toBeGreaterThan(0);
    cleanup();
  });

  it('names the group of controls for a screen reader', () => {
    const card = renderCard(state('downloaded'));
    expect(card.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe(
      `Ações de ${TITLE}`,
    );
  });
});

describe('the card is presentational', () => {
  it('disables every control it cannot answer', () => {
    const card = renderCard(state('downloaded'), {});
    const controls = actionButtons(card);
    expect(controls.length).toBe(2);
    for (const control of controls) expect(control.disabled).toBe(true);
  });

  it('calls the handler of the control that was pressed, once', () => {
    const on = handlers();
    renderCard(state('downloaded'), on);
    fireEvent.click(button(`Assistir ${TITLE}`));
    expect(on.play).toHaveBeenCalledTimes(1);
    expect(on.delete).not.toHaveBeenCalled();
  });

  it('ignores a handler for an action the state does not allow', () => {
    const on = handlers();
    const card = renderCard(state('downloaded'), on);
    expect(actionsRendered(card)).not.toContain('download');
    expect(screen.queryByRole('button', { name: `Baixar ${TITLE}` })).toBeNull();
    expect(on.download).not.toHaveBeenCalled();
  });

  it('paints the visual ring it is given, and nothing else', () => {
    const { container } = render(
      <EpisodeCard state={MOVING_CARD} title={TITLE} handlers={handlers()} ringPercent={42} />,
    );
    expect(container.querySelector('[data-ring-percent]')?.getAttribute('data-ring-percent')).toBe(
      '42',
    );
    cleanup();

    const { container: plain } = render(
      <EpisodeCard state={state('missing')} title={TITLE} handlers={handlers()} />,
    );
    expect(plain.querySelector('[data-ring-percent]')).toBeNull();
  });

  it('exposes the kind as data, so the screen can be asserted without reading styles', () => {
    const card = renderCard(state('missing'));
    expect(card.getAttribute('data-episode-state')).toBe('missing');
  });
});

/** Compile-time check that the handlers map is keyed by the actions the table declares. */
const _covered: EpisodeCardAction[] = [
  'play',
  'download',
  'cancel',
  'delete',
  'info',
  'retry',
  'monitor',
];
void _covered;

/**
 * The `still` skin — the television's row, same union and same table.
 *
 * It exists because the screen must stop deciding buttons inside itself without losing the paint
 * the TV already approved. These tests assert the three halves that could drift: the corners come
 * from `actionsFor` (never from a prop the screen passes), the words come from the `EpisodeDisplay`
 * (never from the card), and the ring's markers never turn into a second verb.
 */
const display = (overrides: Partial<EpisodeDisplay> = {}): EpisodeDisplay => ({
  key: '1:1',
  code: 'S01E01',
  title: 'Episódio 1',
  label: 'S01E01, Episódio 1, não iniciado',
  note: null,
  noteTone: 'action',
  detail: null,
  tag: { text: 'pronto para baixar', tone: 'neutral' },
  seal: null,
  orb: { variant: 'pending', percent: 0, minutes: null, partial: false, label: 'não iniciado' },
  ringPercent: 0,
  downloadingOrb: false,
  progressPercent: null,
  thumbUrl: null,
  number: 1,
  removal: { active: false, undoOpen: false, busy: false },
  upcoming: false,
  ...overrides,
});

const renderStill = (
  cardState: EpisodeCardState,
  displayOverrides: Partial<EpisodeDisplay> = {},
  focus: EpisodeCardFocus = {},
  cardHandlers: EpisodeCardHandlers = handlers(),
  onClick?: () => void,
): HTMLElement => {
  const { container } = render(
    <EpisodeCard
      state={cardState}
      display={display(displayOverrides)}
      seriesTitle="Yagate Kimi ni Naru"
      focus={focus}
      handlers={cardHandlers}
      onClick={onClick}
    />,
  );
  const node = container.querySelector<HTMLElement>('[data-card-id="1:1"]');
  if (node === null) throw new Error('the still did not render');
  return node;
};

const renderPointerStill = (
  cardState: EpisodeCardState,
  on: EpisodeCardHandlers,
  onPointerDown: () => void,
  onClick: () => void,
): HTMLElement => {
  const { container } = render(
    <EpisodeCard
      state={cardState}
      display={display()}
      seriesTitle="Yagate Kimi ni Naru"
      handlers={on}
      onPointerDown={onPointerDown}
      onClick={onClick}
    />,
  );
  const node = container.querySelector<HTMLElement>('[data-card-id="1:1"]');
  if (node === null) throw new Error('the still did not render');
  return node;
};

const corner = (node: HTMLElement, verb: string): HTMLElement | null =>
  node.querySelector<HTMLElement>(`[data-${verb}-id="1:1"]`);

/**
 * The recorded sample travels through the same DTO parse and the same `episodeRow`/`EpisodeCard`
 * pair the screen uses. Kept out of the `it` body so the regression reads as ANTES/DURANTE/DEPOIS.
 */
const progressTorrents = (frame: string): ReturnType<typeof indexProgress> => {
  const envelope = parseProgressEnvelope(frame);
  if (envelope === null) throw new Error('a amostra gravada não passou no DTO real do web');
  return indexProgress(envelope.payload.torrents);
};

const renderProgressRow = (
  fixture: ProgressFixture,
  verdict: TransferVerdict | null,
): { card: HTMLElement; built: ReturnType<typeof episodeRow> } => {
  const built = episodeRow(fixture.episode, null, fixture.now, {
    downloadPercent: verdict?.percent ?? null,
    transfer: verdict,
  });
  const { container } = render(
    <EpisodeCard
      state={built.card}
      display={episodeDisplay(built)}
      seriesTitle="Yagate Kimi ni Naru"
      handlers={handlers()}
    />,
  );
  const card = container.querySelector<HTMLElement>('[data-card-id="1:1"]');
  if (card === null) throw new Error('a linha da TV não renderizou');
  return { card, built };
};

const cancelOf = (card: HTMLElement): HTMLElement | null =>
  card.querySelector<HTMLElement>('[data-cancel-id="1:1"]');

/** The verb is there, but no percentage and no arc: the indeterminate wait. */
const expectNoProgress = (cancel: HTMLElement | null): void => {
  expect(cancel).not.toBeNull();
  expect(cancel?.getAttribute('data-download-progress')).toBeNull();
  expect(cancel?.style.getPropertyValue('--download-progress')).toBe('');
};

/** The same corner carrying the recorded share, in the attribute and in the arc. */
const expectProgress = (cancel: HTMLElement | null, percent: string): void => {
  expect(cancel).not.toBeNull();
  expect(cancel?.getAttribute('data-download-progress')).toBe(percent);
  expect(cancel?.style.getPropertyValue('--download-progress')).toBe(percent);
};

/** `row.ts` kept the share and `state.ts` turned the wait into a real download. */
const expectSampledCard = (built: ReturnType<typeof episodeRow>): void => {
  expect(built.downloadPercent).toBe(43);
  expect(built.card).toMatchObject({ kind: 'downloading', cancelable: true, playable: false });
  expect(built.card).toHaveProperty('percent', 43);
  expect(built.card).toHaveProperty('transfer', { kind: 'moving', percent: 43 });
};

describe('the still skin', () => {
  it('missing: one corner — the download — and no play button at all', () => {
    const node = renderStill(state('missing'), {
      note: 'Assistir enquanto baixa',
      label: 'S01E01, Episódio 1, não iniciado, Assistir enquanto baixa',
    });
    expect(node.getAttribute('data-episode-state')).toBe('missing');
    expect(corner(node, 'download')).not.toBeNull();
    expect(corner(node, 'cancel')).toBeNull();
    expect(corner(node, 'delete')).toBeNull();
    // The still itself is the play control (T40 §1): a button for it would be a second target.
    expect(node.querySelector('button[data-action]')).toBeNull();
    // The sentence is still spoken (T87), it is just no longer painted.
    expect(node.getAttribute('aria-label')).toContain('Assistir enquanto baixa');
    expect(node.textContent).not.toContain('Assistir enquanto baixa');
    expect(node.getAttribute('data-playable')).toBe('false');
  });

  it('a still that fails to load falls back to the episode number (spec 53, U1/U2)', () => {
    const node = renderStill(MOVING_CARD, {
      number: 14,
      thumbUrl: 'http://player.local:8498/thumb/abc123/13?t=30&v=q-14',
    });

    // ANTES/U2: the still is painted and the numeric box is nowhere.
    const img = node.querySelector('img[data-tv-thumb]');
    if (!(img instanceof HTMLImageElement)) throw new Error('still missing before the error');
    expect(img.getAttribute('src')).toContain('/thumb/abc123/13');
    expect(node.querySelector('.tv-series-thumb-fallback')).toBeNull();

    // DURANTE: the player answers 404 (frame bytes not covered yet).
    fireEvent.error(img);

    // DEPOIS/U1: the broken image is gone and the episode number takes its place.
    expect(node.querySelector('img[data-tv-thumb]')).toBeNull();
    expect(node.querySelector('.tv-series-thumb-fallback')?.textContent).toBe('14');

    // Recovery: a new still URL (new download cycle) is tried again, not stuck on the box.
    cleanup();
    const recovered = renderStill(MOVING_CARD, {
      number: 14,
      thumbUrl: 'http://player.local:8498/thumb/abc123/13?t=30&v=q-15',
    });
    expect(recovered.querySelector('img[data-tv-thumb]')?.getAttribute('src')).toContain('v=q-15');
    expect(recovered.querySelector('.tv-series-thumb-fallback')).toBeNull();
  });

  it('downloaded: delete corner stays and the still remains the play control', () => {
    const on = handlers();
    let cardClicks = 0;
    const node = renderStill(state('downloaded'), {}, {}, on, () => {
      cardClicks += 1;
    });
    expect(node.getAttribute('data-playable')).toBe('true');
    const del = corner(node, 'delete') as HTMLButtonElement | null;
    expect(del).not.toBeNull();
    expect(del?.getAttribute('aria-label')).toContain('Excluir o arquivo de S01E01');
    fireEvent.click(del as HTMLButtonElement);
    expect(on.delete).toHaveBeenCalledTimes(1);
    expect(on.play).not.toHaveBeenCalled();
    // The still itself is the play control: no explicit play corner/button.
    expect(corner(node, 'play')).toBeNull();
    expect(node.querySelectorAll('[data-play-id]').length).toBe(0);
    fireEvent.click(node);
    expect(cardClicks).toBe(1);
    expect(corner(node, 'download')).toBeNull();
    expect(corner(node, 'cancel')).toBeNull();
  });

  /**
   * Spec 58 on the still: a file with no proven readiness is neutral — retry + trash, never play
   * or success, and no invented player failure.
   */
  it('unanswered: neutral retry and the trash, no play and no success', () => {
    const node = renderStill(state('unanswered'));
    expect(node.getAttribute('data-episode-state')).toBe('unanswered');
    expect(node.getAttribute('data-playable')).toBe('false');
    expect(corner(node, 'delete')).not.toBeNull();
    expect(corner(node, 'download')).toBeNull();
    expect(corner(node, 'play')).toBeNull();
    expect(node.querySelector('[data-tv-orb]')?.getAttribute('data-tv-orb')).toBe('retry');
    expect(node.textContent).not.toMatch(/Falhou|player_unavailable/);
    expect(node.textContent).not.toContain('baixado');
    expect(node.hasAttribute('data-reason')).toBe(false);
  });

  it('downloading: the cancel corner, and the play flag only when the player serves it', () => {
    const watching = renderStill(MOVING_CARD, {
      note: 'Baixando 42%',
      noteTone: 'progress',
      downloadingOrb: true,
      ringPercent: 42,
      label: 'S01E01, Episódio 1, Baixando 42%',
    });
    expect(watching.getAttribute('data-playable')).toBe('true');
    expect(corner(watching, 'cancel')).not.toBeNull();
    // T87: the row still says it is downloading, now in the accessible name only.
    expect(watching.getAttribute('aria-label')).toContain('Baixando 42%');
    expect(watching.textContent).not.toContain('Baixando 42%');

    cleanup();
    const plain = renderStill(
      { ...MOVING_CARD, playable: false },
      {
        note: 'Baixando 42%',
        noteTone: 'progress',
        ringPercent: 42,
        label: 'S01E01, Episódio 1, Baixando 42%',
      },
    );
    expect(plain.getAttribute('data-playable')).toBe('false');
    expect(corner(plain, 'cancel')).not.toBeNull();
    expect(plain.getAttribute('aria-label')).toContain('Baixando 42%');
  });

  it('downloading: the circle wears the download share, spoken and painted', () => {
    const node = renderStill(MOVING_CARD, { downloadingOrb: true, ringPercent: 42 });
    const orb = node.querySelector<HTMLElement>('[data-tv-orb]');
    expect(orb?.getAttribute('data-tv-orb')).toBe('download');
    expect(orb?.getAttribute('data-ring-percent')).toBe('42');
    expect(orb?.style.getPropertyValue('--tv-ring')).toBe('42');
    expect(orb?.getAttribute('aria-label') ?? orb?.getAttribute('title')).toContain('42');
  });

  it('progresso visível no botão de cancelar do item de EP durante transferência ativa (amostra real de download.progress)', () => {
    // A amostra vem de apps/api/test/contract/fixtures/payloads/download.progress.json — o teste não
    // inventa percentual: torrents[0].percent = 42.7, status = 4, rate_download = 1250000,
    // left_bytes = 500000000 e info_hash = 1111… (todos lidos do arquivo gravado pelo helper).
    const fixture = progressFixture();
    expect(fixture.event).toBe('download.progress');
    const torrents = progressTorrents(fixture.frame);

    // ANTES: sem amostra, o cancelar existe mas não tem atributo de progresso nem arco.
    const before = renderProgressRow(
      fixture,
      transferForEpisode([fixture.queueRow], new Map(), fixture.target, true),
    );
    expectNoProgress(cancelOf(before.card));

    // DURANTE: o join e o veredito reais leem a amostra gravada.
    const verdict = transferForEpisode([fixture.queueRow], torrents, fixture.target, true);
    expect(verdict).toEqual({ kind: 'moving', percent: 43 });
    const during = renderProgressRow(fixture, verdict);
    expectSampledCard(during.built);
    expectProgress(cancelOf(during.card), '43');

    // DEPOIS: a amostra saiu; o botão volta a não ter progresso nem arco.
    cleanup();
    const after = renderProgressRow(
      fixture,
      transferForEpisode([fixture.queueRow], new Map(), fixture.target, true),
    );
    expectNoProgress(cancelOf(after.card));
  });

  it('downloading with assisted progress: no download orb, shows the minutes, cancel keeps 42', () => {
    const NOW = Date.parse('2026-11-21T20:00:00.000Z');
    const ep: TvEpisode = {
      id: 14,
      seriesId: 2,
      season: 1,
      number: 1,
      title: null,
      airDate: '2026-10-02T16:53:00.000Z',
      monitored: true,
      hasFile: false,
      watched: false,
      aired: true,
      file: null,
      status: 'downloading',
      download: {
        queueItemId: 'q-1',
        state: 'downloading',
        phase: 'downloading',
        infoHash: null,
        prepareError: null,
        lastError: null,
        jumpedAt: null,
      },
      pack: null,
      synthetic: false,
      progress: { positionSeconds: 360, durationSeconds: 1440, watched: false },
      thumbUrl: null,
    };
    const playback = {
      enabled: true,
      mode: 'live',
      hash: '0123456789abcdef0123456789abcdef01234567',
      file_index: 0,
      title: 'E01',
      hls_url: null,
      playerBaseUrl: '',
      playerToken: '',
      subtitle: { state: 'ptbr', source: 'embedded', translated: false, track: null },
      playerUrl: 'http://player.local:8482/watch',
    } as unknown as import('../../api/types').PlaybackDTO;
    const row = episodeRow(ep, playback, NOW, {
      downloadPercent: 42,
      transfer: { kind: 'moving', percent: 42 },
    });
    const realDisplay = episodeDisplay(row);
    const node = renderStill(MOVING_CARD, {
      downloadingOrb: realDisplay.downloadingOrb,
      ringPercent: realDisplay.ringPercent,
      orb: realDisplay.orb,
    });
    const orb = node.querySelector<HTMLElement>('[data-tv-orb]');
    // A4: o orb não fala o % de download quando há progresso assistido.
    expect(orb?.getAttribute('aria-label')).toBeNull();
    expect(orb?.getAttribute('data-tv-orb')).not.toBe('download');
    expect(orb?.querySelector('.tv-series-orb-busy')).toBeNull();
    expect(orb?.querySelector('.tv-series-orb-minutes')?.textContent).toBe('6');
    const cancel = corner(node, 'cancel');
    expect(cancel?.getAttribute('data-download-progress')).toBe('42');
    // e o title do orb carrega os minutos assistidos.
    expect(orb?.getAttribute('title')).toContain('6');
  });

  it('removing: the trash stays as the wait, with its ring, and nothing else answers', () => {
    const busy = renderStill({ kind: 'removing', undoOpen: false, busy: true });
    const trash = corner(busy, 'delete');
    expect(trash?.getAttribute('data-delete-busy')).toBe('true');
    expect((trash as HTMLButtonElement).disabled).toBe(true);
    expect(trash?.querySelector('.tv-series-delete-ring')).toBeTruthy();
    expect(corner(busy, 'download')).toBeNull();
    expect(corner(busy, 'cancel')).toBeNull();
    expect(busy.querySelector('[data-tv-removal-band]')).toBeNull();
    expect(busy.getAttribute('aria-busy')).toBe('true');
  });

  it('removing with the notice up: no press, no band, and the state still spoken (T87)', () => {
    const node = renderStill(
      { kind: 'removing', undoOpen: true, busy: false },
      { label: 'S01E01, Episódio 1, removido' },
    );
    // T85: the notice is information. There is no button to press on a row that already left.
    expect(node.textContent).not.toContain('removido');
    expect(node.querySelector('[data-tv-removal-band]')).toBeNull();
    expect(node.getAttribute('aria-label')).toContain('removido');
    expect(node.querySelectorAll('button').length).toBe(1); // the removal's own busy corner
  });

  it('armed: the trash is the question, its glyph a check, its name the whole sentence', () => {
    const node = renderStill(state('downloaded'), {}, { armed: true });
    const trash = corner(node, 'delete');
    expect(trash?.getAttribute('data-delete-armed')).toBe('true');
    expect(trash?.textContent).toBe('');
    expect(trash?.querySelectorAll('svg')).toHaveLength(1);
    expect(trash?.getAttribute('aria-label')).toBe(
      'Confirmar a exclusão do arquivo de S01E01 · Episódio 1 · Yagate Kimi ni Naru',
    );
  });

  it('the cancellation question is spoken, and the corner knows it is asking (T87)', () => {
    const node = renderStill(
      MOVING_CARD,
      {
        note: 'Cancelar o download? OK confirma',
        noteTone: 'danger',
        label: 'S01E01, Episódio 1, Cancelar o download? OK confirma',
      },
      { confirming: true },
    );
    expect(node.textContent).not.toContain('Cancelar o download?');
    expect(node.getAttribute('aria-label')).toContain('Cancelar o download? OK confirma');
    // And the corner itself knows it is asking.
    expect(corner(node, 'cancel')?.getAttribute('data-cancel-confirm')).toBe('true');
  });

  it('what the screen is doing right now is spoken over both (T87)', () => {
    const node = renderStill(
      state('missing'),
      {
        note: 'Nenhum lançamento aprovado',
        noteTone: 'danger',
        detail: 'nada aprovado',
        label: 'S01E01, Episódio 1, Nenhum lançamento aprovado, nada aprovado',
      },
      { pending: 'error' },
    );
    expect(node.textContent).not.toContain('Nenhum lançamento aprovado');
    expect(node.textContent).not.toContain('nada aprovado');
    expect(node.getAttribute('aria-label')).toContain('Nenhum lançamento aprovado, nada aprovado');
    expect(node.getAttribute('data-pending')).toBe('error');
  });

  it('paints the markers the ring reads, and no card of its own', () => {
    const node = renderStill(state('missing'), {}, { focused: true, subfocus: 'download' });
    expect(node.getAttribute('data-tv-card')).toBe('true');
    expect(node.getAttribute('data-focused')).toBe('true');
    expect(node.getAttribute('data-subfocus')).toBe('true');
    expect(corner(node, 'download')?.getAttribute('data-download-focused')).toBe('true');
    // One card per row: the still is a `role="button"` row containing the corner buttons.
    expect(node.getAttribute('role')).toBe('button');
  });

  it('speaks the row’s own sentence, with the failure code only as data (T87)', () => {
    const node = renderStill(
      { kind: 'failed', reason: 'player_unavailable', retryable: false },
      {
        note: failureCopy('player_unavailable'),
        noteTone: 'danger',
        label: `S01E01, Episódio 1, Por que S01E01 falhou, ${failureCopy('player_unavailable')}`,
      },
      { subfocus: 'delete' },
    );
    expect(node.textContent).not.toContain(failureCopy('player_unavailable'));
    expect(node.getAttribute('aria-label')).toContain(failureCopy('player_unavailable'));
    expect(node.getAttribute('data-reason')).toBe('player_unavailable');
    expect(node.textContent).not.toContain('player_unavailable');
  });
});

/**
 * T86 — the corner that just took the OK carries the queue's wait.
 *
 * In its own block so the still sheet's 15-statement budget holds: each case here is one statement
 * of *this* function, and the sheet above already spends its own on the twelve verbs it asserts.
 */
describe('the still skin — o anel de espera do download (T86)', () => {
  it('queuing: the Baixar corner carries the wait ring', () => {
    const node = renderStill(
      state('missing'),
      {},
      { pending: 'queuing', pendingAction: 'download' },
    );
    const download = corner(node, 'download');
    expect(download?.getAttribute('data-download-busy')).toBe('true');
    expect(download?.getAttribute('aria-busy')).toBe('true');
    expect(download?.querySelector('.tv-series-download-ring')).toBeTruthy();
    // The glyph stays: the control still reads as the download it is.
    expect(download?.querySelector('svg')).toBeTruthy();
    // And it stays reachable from the remote.
    expect((download as HTMLButtonElement).disabled).toBe(false);
    expect(download?.getAttribute('tabindex')).toBe('-1');
  });

  it('waiting: the Baixar corner carries the same wait ring', () => {
    const node = renderStill(
      state('missing'),
      {},
      { pending: 'waiting', pendingAction: 'download' },
    );
    const download = corner(node, 'download');
    expect(download?.getAttribute('data-download-busy')).toBe('true');
    expect(download?.getAttribute('aria-busy')).toBe('true');
    expect(download?.querySelector('.tv-series-download-ring')).toBeTruthy();
    expect(download?.querySelector('svg')).toBeTruthy();
  });

  it.each(['none', 'error'] as const)(
    '%s: no busy marker, no aria-busy and no ring — the glyph stays',
    (pending) => {
      const node = renderStill(state('missing'), {}, { pending });
      const download = corner(node, 'download');
      expect(download?.hasAttribute('data-download-busy')).toBe(false);
      expect(download?.hasAttribute('aria-busy')).toBe(false);
      expect(download?.querySelector('.tv-series-download-ring')).toBeNull();
      expect(download?.querySelector('svg')).toBeTruthy();
    },
  );

  it('monitor: the future episode corner wears its own wait ring and error tone', () => {
    const upcoming: EpisodeCardState = {
      kind: 'upcoming',
      airDate: null,
      note: 'Em breve',
      monitored: false,
    };
    const node = renderStill(upcoming, {}, { pending: 'queuing', pendingAction: 'monitor' });
    const monitor = corner(node, 'monitor');
    expect(monitor?.getAttribute('data-monitor-busy')).toBe('true');
    expect(monitor?.getAttribute('aria-busy')).toBe('true');
    expect(monitor?.querySelector('.tv-series-monitor-ring')).toBeTruthy();
    expect(monitor?.getAttribute('data-monitor-error')).toBeNull();
    expect(monitor?.querySelector('svg')).toBeTruthy();

    cleanup();
    const failed = renderStill(upcoming, {}, { pending: 'error', pendingAction: 'monitor' });
    const errored = corner(failed, 'monitor');
    expect(errored?.getAttribute('data-monitor-busy')).toBe('false');
    expect(errored?.getAttribute('data-monitor-error')).toBe('true');
    expect(errored?.querySelector('.tv-series-monitor-ring')).toBeNull();
  });

  it('queuing: pressing the ringed corner fires its handler exactly once', () => {
    const on = handlers();
    const node = renderStill(state('missing'), {}, { pending: 'queuing' }, on);
    const download = corner(node, 'download') as HTMLButtonElement;
    fireEvent.click(download);
    expect(on.download).toHaveBeenCalledTimes(1);
    expect(on.play).not.toHaveBeenCalled();
    expect(on.cancel).not.toHaveBeenCalled();
    expect(node.getAttribute('data-pending')).toBe('queuing');
  });
});

/**
 * T87 — the feedback round of the TV card (C1–C5): a failed row that does not play, the three waits
 * living on the control that started them, and the state text leaving the pixels (it stays spoken).
 */
describe('the still skin — failure, waits and no captions (T87)', () => {
  const FAILED: EpisodeCardState = {
    kind: 'failed',
    reason: 'download_failed',
    retryable: true,
  };

  const busyOrb = (node: HTMLElement): HTMLElement =>
    node.querySelector<HTMLElement>('[data-tv-orb]') as HTMLElement;

  it('failed: the big circle is the retry, and the card speaks the try-again', () => {
    const on = handlers();
    let cardClicks = 0;
    const node = renderStill(
      FAILED,
      { label: 'S01E01, Episódio 1, Tentar de novo S01E01' },
      {},
      on,
      () => {
        cardClicks += 1;
        on.retry?.();
      },
    );
    const orb = busyOrb(node);
    expect(orb.getAttribute('data-tv-orb')).toBe('retry');
    expect(orb.querySelector('.tv-series-retry-glyph')).toBeTruthy();
    expect(orb.querySelector('.tv-series-info-glyph')).toBeNull();
    expect(orb.querySelector('.tv-series-orb-minutes')).toBeNull();
    expect(node.getAttribute('aria-label')).toContain('Tentar de novo S01E01');
    // The circle is not a second button: the card itself is the control.
    fireEvent.click(node);
    expect(cardClicks).toBe(1);
    expect(on.retry).toHaveBeenCalledTimes(1);
    expect(on.play).not.toHaveBeenCalled();
  });

  it('failed: exactly two controls — the card and one info corner, no play and no trash', () => {
    const on = handlers();
    const node = renderStill(FAILED, {}, {}, on);
    // One real button: the info corner. The card (role=button) is the other control.
    const buttons = node.querySelectorAll('button');
    expect(buttons).toHaveLength(1);
    expect(corner(node, 'info')?.getAttribute('aria-label')).toBe('Por que S01E01 falhou');
    expect(corner(node, 'download')).toBeNull();
    expect(corner(node, 'cancel')).toBeNull();
    expect(corner(node, 'delete')).toBeNull();
    expect(node.getAttribute('data-playable')).toBe('false');
    fireEvent.click(corner(node, 'info') as HTMLButtonElement);
    expect(on.info).toHaveBeenCalledTimes(1);
    expect(on.retry).not.toHaveBeenCalled();
  });

  it.each(['queuing', 'waiting'] as const)(
    'play pending (%s): the circle spins and the download corner stays idle (A4/bug 3)',
    (phase) => {
      const node = renderStill(
        state('missing'),
        { note: 'Preparando o player…', noteTone: 'progress' },
        { pending: phase, pendingAction: 'watch' },
      );
      const orb = busyOrb(node);
      expect(orb.getAttribute('data-play-busy')).toBe('true');
      expect(orb.getAttribute('aria-busy')).toBe('true');
      expect(orb.querySelector('.tv-series-orb-busy')).toBeTruthy();
      // Bug 3: play wait must not animate the download corner.
      const download = corner(node, 'download');
      expect(download?.getAttribute('data-download-busy')).not.toBe('true');
      expect(download?.getAttribute('aria-busy')).not.toBe('true');
      expect(download?.querySelector('.tv-series-download-ring')).toBeNull();
      expect(node.textContent).not.toContain('Preparando');
    },
  );

  it.each(['none', 'error'] as const)('%s: the play wait is gone', (phase) => {
    const node = renderStill(
      state('missing'),
      { note: 'Preparando o player…', noteTone: 'progress' },
      { pending: phase, pendingAction: 'watch' },
    );
    expect(busyOrb(node).hasAttribute('data-play-busy')).toBe(false);
    expect(busyOrb(node).querySelector('.tv-series-orb-busy')).toBeNull();
  });

  it('download pending: the Baixar corner spins and the circle does not', () => {
    const node = renderStill(
      state('missing'),
      { note: 'Enfileirando…', noteTone: 'progress' },
      { pending: 'queuing', pendingAction: 'download' },
    );
    const download = corner(node, 'download') as HTMLButtonElement;
    expect(download.getAttribute('data-download-busy')).toBe('true');
    expect(download.getAttribute('aria-busy')).toBe('true');
    expect(download.querySelector('.tv-series-download-ring')).toBeTruthy();
    expect(busyOrb(node).hasAttribute('data-play-busy')).toBe(false);
    expect(busyOrb(node).querySelector('.tv-series-orb-busy')).toBeNull();
  });

  it.each([
    ['preparing', { kind: 'preparing', playable: false } as EpisodeCardState],
    [
      'downloading without a usable sample',
      {
        kind: 'downloading',
        percent: 0,
        cancelable: true,
        playable: false,
        transfer: { kind: 'undetermined', percent: null },
      } as EpisodeCardState,
    ],
    [
      'downloading with the client queueing',
      {
        kind: 'downloading',
        percent: 0,
        cancelable: true,
        playable: false,
        transfer: { kind: 'queued', percent: null },
      } as EpisodeCardState,
    ],
    [
      'downloading with no client sample',
      {
        kind: 'downloading',
        percent: 0,
        cancelable: true,
        playable: false,
        transfer: { kind: 'not_started', percent: null },
      } as EpisodeCardState,
    ],
    [
      'downloading with the torrent absent',
      {
        kind: 'downloading',
        percent: 0,
        cancelable: true,
        playable: false,
        transfer: { kind: 'absent', percent: null },
      } as EpisodeCardState,
    ],
  ])('%s: the Cancelar corner carries the indeterminate ring', (_label, cardState) => {
    const node = renderStill(cardState);
    const cancel = corner(node, 'cancel') as HTMLButtonElement;
    expect(cancel.getAttribute('data-download-busy')).toBe('true');
    expect(cancel.getAttribute('aria-busy')).toBe('true');
    expect(cancel.querySelector('.tv-series-cancel-ring')).toBeTruthy();
    expect(cancel.disabled).toBe(false);
  });

  it('stalled at 0%: the start tag and the indeterminate ring, never a 0% arc (S37)', () => {
    // A linha real: a fixture gravada passa pelo mesmo DTO e o mesmo `episodeRow`/`episodeDisplay`.
    const { card } = renderProgressRow(progressFixture(), { kind: 'stalled', percent: 0 });
    // ANTES: um torrent parado em 0 não prova byte nenhum — a tag é a de começo.
    expect(card.querySelector('.tv-series-status-tag')?.textContent).toBe('Iniciando download');
    const cancel = cancelOf(card) as HTMLButtonElement;
    // DURANTE: o cancel gira como loading indeterminado e o controle está busy.
    expect(cancel.getAttribute('data-download-busy')).toBe('true');
    expect(cancel.getAttribute('aria-busy')).toBe('true');
    expect(cancel.querySelector('.tv-series-cancel-ring')).toBeTruthy();
    // DEPOIS: nenhum arco determinístico de 0% pintado.
    expect(cancel.querySelector('.tv-series-cancel-progress')).toBeNull();
    expectNoProgress(cancel);
    expect(cancel.getAttribute('data-download-progress')).toBeNull();
  });

  it('downloading at 42%: the Cancelar corner paints the determinate arc, with no text', () => {
    const node = renderStill(MOVING_CARD, { note: 'Baixando 42%', ringPercent: 42 });
    const cancel = corner(node, 'cancel') as HTMLButtonElement;
    expect(cancel.getAttribute('data-download-progress')).toBe('42');
    expect(cancel.style.getPropertyValue('--download-progress')).toBe('42');
    expect(cancel.hasAttribute('data-download-busy')).toBe(false);
    expect(cancel.querySelector('.tv-series-cancel-progress')).toBeTruthy();
    expect(cancel.querySelector('.tv-series-cancel-ring')).toBeNull();
    expect(node.textContent).not.toContain('Baixando');
    expect(node.textContent).not.toContain('42%');
  });

  it('play pending during a real download: cancel keeps determinate progress and download stays idle (A3/A4)', () => {
    const node = renderStill(
      MOVING_CARD,
      { note: 'Baixando 42%', ringPercent: 42 },
      { pending: 'waiting', pendingAction: 'watch' },
    );
    const cancel = corner(node, 'cancel') as HTMLButtonElement;
    expect(cancel.getAttribute('data-download-progress')).toBe('42');
    expect(cancel.style.getPropertyValue('--download-progress')).toBe('42');
    expect(cancel.hasAttribute('data-download-busy')).toBe(false);
    expect(cancel.querySelector('.tv-series-cancel-progress')).toBeTruthy();
    expect(cancel.querySelector('.tv-series-cancel-ring')).toBeNull();
    // play wait lives on the orb, never on the download corner
    expect(busyOrb(node).getAttribute('data-play-busy')).toBe('true');
    const download = corner(node, 'download');
    if (download) {
      expect(download.getAttribute('data-download-busy')).not.toBe('true');
      expect(download.querySelector('.tv-series-download-ring')).toBeNull();
    } else {
      // downloading row shows cancel corner, not download corner
      expect(node.querySelector('.tv-series-download-ring')).toBeNull();
    }
  });

  it('importing: no Cancel corner and no download ring — the state is arrived at 100 (M4)', () => {
    const importing: TvEpisode = {
      id: 14,
      seriesId: 2,
      season: 1,
      number: 1,
      title: null,
      airDate: '2026-10-02T16:53:00.000Z',
      monitored: true,
      hasFile: false,
      watched: false,
      aired: true,
      file: null,
      status: 'downloading',
      download: {
        queueItemId: 'q-importing',
        state: 'importing',
        phase: 'importing',
        infoHash: null,
        prepareError: null,
        lastError: null,
        jumpedAt: null,
      },
      pack: null,
      synthetic: false,
      progress: null,
      thumbUrl: null,
    };
    const row = episodeRow(importing, null, Date.parse('2026-12-04T15:00:00.000Z'), {
      transfer: { kind: 'arrived', percent: 100 },
    });
    const display = episodeDisplay(row);
    expect(row.card).toMatchObject({
      kind: 'downloading',
      percent: 100,
      cancelable: false,
      transfer: { kind: 'arrived', percent: 100 },
    });
    expect(display.downloadingOrb).toBe(false);

    const { container } = render(
      <EpisodeCard state={row.card} display={display} handlers={handlers()} />,
    );
    const node = container.querySelector<HTMLElement>('[data-card-id="1:1"]');
    if (node === null) throw new Error('the importing card did not render');
    const cancel = corner(node, 'cancel') as HTMLButtonElement | null;
    expect(cancel).not.toBeNull();
    expect(cancel?.disabled).toBe(true);
    const orb = node.querySelector<HTMLElement>('[data-tv-orb]');
    expect(orb?.getAttribute('data-tv-orb')).not.toBe('download');
    expect(orb?.getAttribute('data-ring-percent')).not.toBe('100');
  });

  it('cancel in flight: the button is busy, blocked and carries the ring', () => {
    const node = renderStill(
      MOVING_CARD,
      { tag: { text: 'cancelando', tone: 'progress' } },
      { pending: 'queuing', pendingAction: 'cancel' },
    );
    const cancel = corner(node, 'cancel') as HTMLButtonElement;
    expect(cancel.getAttribute('data-cancel-busy')).toBe('true');
    expect(cancel.getAttribute('aria-busy')).toBe('true');
    expect(cancel.querySelector('.tv-series-cancel-ring')).toBeTruthy();
    // Paridade com a remoção: pendente é bloqueado no botão, não um clique recusado na fachada.
    expect(cancel.disabled).toBe(true);
    expect(cancel.getAttribute('tabindex')).toBe('-1');
    // A1/A2: while cancel is in flight the card blocks play activation.
    expect(node.getAttribute('data-card-cancel-busy')).toBe('true');
    expect(node.getAttribute('aria-disabled')).toBe('true');
    expect(node.querySelector('.tv-series-status-tag')?.textContent).toBe('cancelando');
  });

  it('cancel confirmation: blocks card play activation but keeps cancel button clickable (A1)', () => {
    const on = handlers();
    let cardClicks = 0;
    const node = renderStill(
      MOVING_CARD,
      // S30: the open question does not repaint the badge; the download word stays until the
      // second click creates the pending cancel. The card's aria-label follows the same tag.
      {
        note: 'Baixando 42%',
        ringPercent: 42,
        label: 'S01E01, Episódio 1, baixando 42%',
        tag: { text: 'baixando 42%', tone: 'progress' },
      },
      { confirming: true, subfocus: 'cancel' },
      on,
      () => {
        cardClicks += 1;
        on.play?.();
      },
    );
    // First click already happened (confirmation open) — play must not start.
    fireEvent.click(node);
    expect(cardClicks).toBe(0);
    expect(on.play).not.toHaveBeenCalled();
    expect(node.getAttribute('data-card-cancel-confirming')).toBe('true');
    expect(node.getAttribute('aria-disabled')).toBe('true');
    // S30: the badge still says what the row is while the question is open; "cancelando" belongs
    // to the confirmed cancellation only. The accessible name must carry no cancellation either.
    expect(node.querySelector('.tv-series-status-tag')?.textContent).toBe('baixando 42%');
    expect(node.querySelector('.tv-series-status-tag')?.textContent).not.toBe('cancelando');
    expect(node.getAttribute('aria-label')).toContain('baixando 42%');
    expect(node.getAttribute('aria-label')).not.toContain('cancelando');
    // Armed como o delete: o glifo vira o check da confirmação — o stop não está mais no botão.
    const armedCancel = corner(node, 'cancel') as HTMLButtonElement;
    expect(armedCancel.disabled).toBe(false);
    expect(armedCancel.querySelector('.tv-series-delete-glyph')).toBeTruthy();
    expect(armedCancel.querySelector('.tv-series-cancel-glyph')).toBeNull();
    // The cancel button is still clickable so the second click can confirm.
    fireEvent.click(armedCancel);
    expect(on.cancel).toHaveBeenCalledTimes(1);
  });

  /** S30: the real display built from a recorded 42% sample, with the question open, is still a download. */
  it('S30: a pergunta aberta não repinta o badge nem o nome acessível da amostra real', () => {
    const fixture = progressFixture();
    const built = episodeRow(fixture.episode, null, fixture.now, {
      downloadPercent: 42,
      transfer: { kind: 'moving', percent: 42 },
    });
    const display = episodeDisplay(built, { confirming: true });
    const { container } = render(
      <EpisodeCard
        state={built.card}
        display={display}
        seriesTitle="Yagate Kimi ni Naru"
        handlers={handlers()}
      />,
    );
    const node = container.querySelector<HTMLElement>('[data-card-id="1:1"]');
    if (node === null) throw new Error('a linha da TV não renderizou');
    expect(display.tag).toEqual({ text: 'baixando 42%', tone: 'progress' });
    expect(node.querySelector('.tv-series-status-tag')?.textContent).toBe('baixando 42%');
    expect(node.querySelector('.tv-series-status-tag')?.textContent).not.toBe('cancelando');
    const spoken = (node.getAttribute('aria-label') ?? '').toLowerCase();
    expect(spoken).toContain('baixando 42%');
    expect(spoken).not.toContain('cancelando');
  });

  const BANNED = [
    'Fila de download',
    'Baixando',
    'Preparando',
    'Cancelar o download?',
    'removido',
    'pronto para assistir',
    'PT-BR',
    'ao vivo',
    'sem legenda',
  ];

  it.each<[string, EpisodeCardState, Partial<EpisodeDisplay>]>([
    ['missing', state('missing'), { note: 'Fila de download' }],
    [
      'downloading',
      MOVING_CARD,
      {
        note: 'Baixando 42%',
        seal: { label: 'PT-BR', tone: 'success' },
        detail: 'Cancelar o download? OK confirma',
      },
    ],
    ['preparing', state('preparing'), { note: 'Preparando o player…' }],
    ['removing', state('removing'), { note: 'removido' }],
    [
      'downloaded',
      state('downloaded'),
      { seal: { label: 'pronto para assistir', tone: 'success' } },
    ],
    ['unanswered', state('unanswered'), { seal: { label: 'ao vivo', tone: 'warning' } }],
    ['missing with a detail', state('missing'), { note: 'sem legenda' }],
  ])(
    'prints no state caption on %s, while keeping the code and the title',
    (_name, cardState, overrides) => {
      const node = renderStill(cardState, overrides);
      expect(BANNED.filter((word) => node.textContent?.includes(word))).toEqual([]);
      expect(node.textContent).toContain('S01E01');
      expect(node.textContent).toContain('Episódio 1');
      expect(node.querySelector('[data-tv-removal-band]')).toBeNull();
      expect(node.querySelector('.tv-series-item-state')).toBeNull();
      expect(node.querySelector('.tv-series-item-detail')).toBeNull();
      expect(node.querySelector('.tv-series-seal')).toBeNull();
      expect(node.querySelector('.tv-series-spinner')).toBeNull();
    },
  );

  it.each<[string, EpisodeCardState, Partial<EpisodeDisplay>, string]>([
    [
      'upcoming',
      { kind: 'upcoming', airDate: null, note: 'Em breve', monitored: false },
      { label: 'S01E01, Episódio 1, Em breve' },
      'Em breve',
    ],
    [
      'downloaded',
      state('downloaded'),
      { seal: { label: 'pronto para assistir', tone: 'success' }, label: 'pronto para assistir' },
      'pronto para assistir',
    ],
    ['downloading', MOVING_CARD, { label: 'S01E01, Episódio 1, Baixando 42%' }, 'Baixando 42%'],
    ['missing', state('missing'), { label: 'S01E01, Episódio 1, sem arquivo' }, 'sem arquivo'],
    [
      'failed',
      FAILED,
      { label: 'S01E01, Episódio 1, Por que S01E01 falhou' },
      'Por que S01E01 falhou',
    ],
    [
      'removing',
      { kind: 'removing', undoOpen: true, busy: false },
      { label: 'S01E01, Episódio 1, removido' },
      'removido',
    ],
  ])('keeps the %s sentence in the accessible name', (_name, cardState, overrides, expected) => {
    const node = renderStill(cardState, overrides);
    expect(node.getAttribute('aria-label')).toContain(expected);
  });
});

/**
 * S8.1 — a file the player refused must not be a dead end. The still paints the trash for a real
 * file and keeps the retry; a fileless failure keeps its info + retry and never grows a trash.
 */
describe('the still skin — a refused file offers the trash (S8.1)', () => {
  const refusedFile: EpisodeCardState = {
    kind: 'failed',
    reason: 'player_refused',
    retryable: false,
    hasFile: true,
  };
  const filelessFailure: EpisodeCardState = {
    kind: 'failed',
    reason: 'download_failed',
    retryable: true,
    hasFile: false,
  };
  const orbOf = (node: HTMLElement): HTMLElement =>
    node.querySelector<HTMLElement>('[data-tv-orb]') as HTMLElement;

  it('with a file: a delete corner, never a download corner', () => {
    const node = renderStill(refusedFile, {
      label: 'S01E01, Episódio 1, Por que S01E01 falhou',
    });
    expect(node.getAttribute('data-episode-state')).toBe('failed');
    expect(node.querySelector('[data-delete-id="1:1"]')).not.toBeNull();
    expect(node.querySelector('[data-download-id="1:1"]')).toBeNull();
    expect(node.querySelector('[data-cancel-id="1:1"]')).toBeNull();
    expect(corner(node, 'delete')?.getAttribute('aria-label')).toContain('Excluir o arquivo');
    // The retry is still the card itself — the explanation lives in the spoken label.
    expect(node.getAttribute('aria-label')).toContain('Por que S01E01 falhou');
  });

  it('without a file: no trash and no download, the card still retries', () => {
    const node = renderStill(filelessFailure);
    expect(node.getAttribute('data-episode-state')).toBe('failed');
    expect(node.querySelector('[data-delete-id="1:1"]')).toBeNull();
    expect(node.querySelector('[data-download-id="1:1"]')).toBeNull();
    expect(orbOf(node).getAttribute('data-tv-orb')).toBe('retry');
  });

  it('the trash is the usual two-press removal: idle, armed, pressed again', () => {
    const on = handlers();

    // ANTES: a plain trash. The first press reaches the screen's delete handler, whose own armed
    // window (not this component) decides that it is only a question.
    const idle = renderStill(refusedFile, {}, { subfocus: 'delete' }, on);
    const trash = corner(idle, 'delete') as HTMLButtonElement;
    expect(trash.getAttribute('data-delete-id')).toBe('1:1');
    expect(trash.getAttribute('data-delete-armed')).toBe('false');
    expect(trash.getAttribute('aria-label')).toContain('Excluir o arquivo');
    fireEvent.click(trash);
    expect(on.delete).toHaveBeenCalledTimes(1);
    expect(on.retry).toHaveBeenCalledTimes(0);

    // DURANTE: the screen's armed window paints the confirmation; no second press happened yet.
    cleanup();
    const armed = renderStill(refusedFile, {}, { armed: true, subfocus: 'delete' }, on);
    const confirming = corner(armed, 'delete') as HTMLButtonElement;
    expect(confirming.getAttribute('data-delete-armed')).toBe('true');
    expect(confirming.getAttribute('aria-label')).toContain('Confirmar a exclusão');
    expect(on.delete).toHaveBeenCalledTimes(1);

    // DEPOIS: the second press reaches the same handler again (now a delete); no other verb fires.
    fireEvent.click(confirming);
    expect(on.delete).toHaveBeenCalledTimes(2);
    expect(on.retry).toHaveBeenCalledTimes(0);
    expect(on.download).toHaveBeenCalledTimes(0);
  });
});

describe('the still skin — one status tag (lane tv-status-tags)', () => {
  const tagOf = (node: HTMLElement): HTMLElement | null =>
    node.querySelector<HTMLElement>('.tv-series-status-tag');

  it('prints exactly one tag, with the text and the tone the display decided', () => {
    const node = renderStill(state('downloaded'), {
      tag: { text: 'baixado', tone: 'success' },
    });
    expect(node.querySelectorAll('.tv-series-status-tag')).toHaveLength(1);
    expect(tagOf(node)?.textContent).toBe('baixado');
    expect(tagOf(node)?.getAttribute('data-tone')).toBe('success');
    expect(tagOf(node)?.getAttribute('data-status-tag')).toBe('baixado');
  });

  it('renders the tag inside the body, after the episode title', () => {
    const node = renderStill(state('downloaded'), {
      tag: { text: 'baixado', tone: 'success' },
    });
    const body = node.querySelector('.tv-series-item-body');
    const title = body?.querySelector('.tv-series-item-title');
    const tag = body?.querySelector('.tv-series-status-tag');
    expect(body).not.toBeNull();
    expect(title).not.toBeNull();
    expect(tag).not.toBeNull();
    const children = Array.from(body?.children ?? []);
    expect(children.indexOf(title as Element)).toBeLessThan(children.indexOf(tag as Element));
  });

  it('is the only visible status text: the old captions stay off the pixels (A3)', () => {
    const node = renderStill(state('downloaded'), {
      note: 'Baixando 42%',
      seal: { label: 'pronto para assistir', tone: 'success' },
      detail: 'Cancelar o download? OK confirma',
      tag: { text: 'baixado', tone: 'success' },
    });
    expect(node.querySelectorAll('.tv-series-status-tag')).toHaveLength(1);
    expect(tagOf(node)?.textContent).toBe('baixado');
    // The sentence, the seal and the detail are spoken only: no second line anywhere.
    expect(node.querySelector('.tv-series-item-state')).toBeNull();
    expect(node.querySelector('.tv-series-seal')).toBeNull();
    expect(node.querySelector('.tv-series-item-detail')).toBeNull();
    expect(node.querySelector('[data-tv-removal-band]')).toBeNull();
    expect(node.querySelector('.tv-series-spinner')).toBeNull();
    // The code and the title stay, and the badge is the only state word painted.
    expect(node.textContent).toContain('S01E01');
    expect(node.textContent).toContain('Episódio 1');
    expect(node.textContent).not.toContain('Baixando');
    expect(node.textContent).not.toContain('pronto para assistir');
    expect(node.textContent).not.toContain('Cancelar o download?');
  });

  it.each([
    ['removendo', 'removendo', 'danger'],
    ['cancelando', 'cancelando', 'progress'],
    ['falhou', 'falhou', 'danger'],
    ['baixando 42%', 'baixando 42%', 'progress'],
    ['Iniciando download', 'Iniciando download', 'progress'],
    ['aguardando lançamento', 'aguardando lançamento', 'soon'],
    ['pronto para agendar', 'pronto para agendar', 'soon'],
    ['baixado', 'baixado', 'success'],
    ['pronto para baixar', 'pronto para baixar', 'neutral'],
  ] as const)('paints the %s tag', (text, expected, tone) => {
    const node = renderStill(state('missing'), {
      tag: { text, tone },
      label: `S01E01, Episódio 1, ${text}`,
    });
    expect(tagOf(node)?.textContent).toBe(expected);
    expect(tagOf(node)?.getAttribute('data-tone')).toBe(tone);
    // A4: the accessible name carries the badge.
    expect(node.getAttribute('aria-label')).toContain(expected);
  });
});

describe('button-level blocking — o clique do card passa pela fachada (T2)', () => {
  it('removing: clicar no card não chama o onClick da tela', () => {
    const onClick = vi.fn();
    const node = renderStill(state('removing'), {}, {}, handlers(), onClick);
    fireEvent.click(node);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('downloading com confirmação de cancelamento: clicar no card não chama o onClick', () => {
    const onClick = vi.fn();
    const node = renderStill(MOVING_CARD, {}, { confirming: true }, handlers(), onClick);
    fireEvent.click(node);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('downloaded: clicar no card chama o onClick da tela uma única vez', () => {
    const onClick = vi.fn();
    const node = renderStill(state('downloaded'), {}, {}, handlers(), onClick);
    fireEvent.click(node);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('removing: o marcador de remoção (secondary bloqueado) está disabled', () => {
    const node = renderStill(state('removing'));
    const marker = corner(node, 'delete') as HTMLButtonElement | null;
    expect(marker).not.toBeNull();
    expect(marker?.disabled).toBe(true);
  });
});

describe('pointer actions stay on the control (spec 76)', () => {
  const cases: Array<[string, EpisodeCardState, string, keyof EpisodeCardHandlers]> = [
    ['Baixar', state('missing'), 'download', 'download'],
    ['Cancelar', MOVING_CARD, 'cancel', 'cancel'],
    ['Excluir', state('downloaded'), 'delete', 'delete'],
    [
      'Monitorar',
      { kind: 'upcoming', airDate: null, note: 'Em breve', monitored: false },
      'monitor',
      'monitor',
    ],
    ['Info', { kind: 'failed', reason: 'player_unavailable', retryable: true }, 'info', 'info'],
  ];

  const handlerNames = (on: EpisodeCardHandlers): (keyof EpisodeCardHandlers)[] =>
    Object.keys(on) as (keyof EpisodeCardHandlers)[];

  const callCount = (fn: (() => void) | undefined): number =>
    vi.mocked(fn as () => void).mock.calls.length;

  const expectOnly = (
    on: EpisodeCardHandlers,
    target: keyof EpisodeCardHandlers,
    times = 1,
  ): void => {
    expect(handlerNames(on).map((name) => callCount(on[name]))).toEqual(
      handlerNames(on).map((name) => (name === target ? times : 0)),
    );
  };

  it.each(cases)(
    '%s: pointerdown + click no canto executa só a ação e não chega ao card',
    (_label, cardState, verb, handlerName) => {
      const on = handlers();
      const onPointerDown = vi.fn();
      const onClick = vi.fn();
      const node = renderPointerStill(cardState, on, onPointerDown, onClick);
      const control = corner(node, verb);
      if (!(control instanceof HTMLButtonElement)) throw new Error(`missing ${verb} corner`);

      fireEvent.pointerDown(control);
      fireEvent.click(control);

      expectOnly(on, handlerName);
      expect(onPointerDown).not.toHaveBeenCalled();
      expect(onClick).not.toHaveBeenCalled();
    },
  );

  const plainCases: Array<[EpisodeCardAction, EpisodeCardState]> = [
    ['play', state('downloaded')],
    ['download', state('missing')],
    ['cancel', MOVING_CARD],
    ['delete', state('downloaded')],
    ['monitor', { kind: 'upcoming', airDate: null, note: 'Em breve', monitored: false }],
    ['info', { kind: 'failed', reason: 'player_unavailable', retryable: true }],
    ['retry', { kind: 'failed', reason: 'player_unavailable', retryable: true }],
  ];

  it.each(plainCases)(
    'plain: a ação %s executa só ela e não vaza para o card',
    (action, cardState) => {
      const on = handlers();
      const onPointerDown = vi.fn();
      const onClick = vi.fn();
      render(
        <EpisodeCard
          state={cardState}
          title={TITLE}
          handlers={on}
          onPointerDown={onPointerDown}
          onClick={onClick}
        />,
      );
      const control = document.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`);
      if (control === null) throw new Error(`missing plain ${action}`);

      fireEvent.pointerDown(control);
      fireEvent.click(control);

      expectOnly(on, action);
      expect(onPointerDown).not.toHaveBeenCalled();
      expect(onClick).not.toHaveBeenCalled();
    },
  );
});
