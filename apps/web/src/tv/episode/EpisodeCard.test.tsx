import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EpisodeCard } from './EpisodeCard';
import type { EpisodeCardHandlers } from './EpisodeCard';
import type { EpisodeCardAction } from './actions';
import type { EpisodeCardState } from './state';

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
 */

afterEach(cleanup);

const TITLE = 'S04E01 · O primeiro dia';

const handlers = (): EpisodeCardHandlers => ({
  play: vi.fn(),
  download: vi.fn(),
  cancel: vi.fn(),
  delete: vi.fn(),
  undo: vi.fn(),
  retry: vi.fn(),
});

const state = (kind: EpisodeCardState['kind']): EpisodeCardState => {
  switch (kind) {
    case 'upcoming':
      return { kind: 'upcoming' };
    case 'unavailable':
      return { kind: 'unavailable', reason: 'no_release' };
    case 'missing':
      return { kind: 'missing' };
    case 'preparing':
      return { kind: 'preparing' };
    case 'downloading':
      return { kind: 'downloading', percent: 42, cancelable: true };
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
  it('upcoming: the date is the whole card, and no control', () => {
    const card = renderCard(state('upcoming'));
    expect(card.getAttribute('data-episode-state')).toBe('upcoming');
    expect(actionsRendered(card)).toEqual([]);
    expect(explanation(card)).toBe('Em breve');
    expect(card.textContent).toContain(TITLE);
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

  it('preparing: cancel, with the note the api sent', () => {
    const card = renderCard({ kind: 'preparing', note: 'Preparando o player…' });
    expect(actionsRendered(card)).toEqual(['cancel']);
    expect(button(`Cancelar o download de ${TITLE}`).disabled).toBe(false);
    expect(explanation(card)).toBe('Preparando o player…');
  });

  it('preparing: says what it is doing even when the api sent no note', () => {
    const card = renderCard({ kind: 'preparing' });
    expect(explanation(card)).toBe('Preparando o download…');
  });

  it('downloading: watch while it downloads, and cancel it', () => {
    const card = renderCard({ kind: 'downloading', percent: 42, cancelable: true });
    expect(actionsRendered(card)).toEqual(['play', 'cancel']);
    expect(button(`Assistir enquanto baixa ${TITLE} · 42%`).disabled).toBe(false);
    expect(button(`Cancelar o download de ${TITLE}`).disabled).toBe(false);
    expect(explanation(card)).toBe('Baixando… 42%');
  });

  it('downloading: only play while the file is being placed', () => {
    const card = renderCard({ kind: 'downloading', percent: 100, cancelable: false });
    expect(actionsRendered(card)).toEqual(['play']);
    expect(explanation(card)).toBe('Baixando… 100%');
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

  it('removing with the undo window open: only undo, and it says so', () => {
    const card = renderCard({ kind: 'removing', undoOpen: true, busy: false });
    expect(actionsRendered(card)).toEqual(['undo']);
    expect(button(`Desfazer a remoção de ${TITLE}: baixa o episódio de novo`).disabled).toBe(false);
    expect(explanation(card)).toBe('Removido · desfazer disponível');
  });

  it('removing while the delete is in flight: no control, a busy card and the reason', () => {
    const card = renderCard({ kind: 'removing', undoOpen: false, busy: true });
    expect(actionsRendered(card)).toEqual([]);
    expect(card.getAttribute('aria-busy')).toBe('true');
    expect(explanation(card)).toBe('Removendo o arquivo…');
  });

  it('failed and retryable: the reason, a retry, and a download', () => {
    const card = renderCard({ kind: 'failed', reason: 'player_unavailable', retryable: true });
    expect(actionsRendered(card)).toEqual(['retry', 'download']);
    expect(button(`Tentar de novo ${TITLE}`).disabled).toBe(false);
    expect(button(`Baixar ${TITLE}`).disabled).toBe(false);
    expect(explanation(card)).toBe('Falhou: player_unavailable');
  });

  it('failed and not retryable: a retry only — no download over a file that is already there', () => {
    const card = renderCard({ kind: 'failed', reason: 'player_refused', retryable: false });
    expect(actionsRendered(card)).toEqual(['retry']);
    expect(explanation(card)).toBe('Falhou: player_refused');
  });
});

describe('the invariant of §2.2 — never a card with no control and no reason', () => {
  const kinds: EpisodeCardState['kind'][] = [
    'upcoming',
    'unavailable',
    'missing',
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
      <EpisodeCard
        state={{ kind: 'downloading', percent: 42, cancelable: true }}
        title={TITLE}
        handlers={handlers()}
        ringPercent={42}
      />,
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
const _covered: EpisodeCardAction[] = ['play', 'download', 'cancel', 'delete', 'undo', 'retry'];
void _covered;
