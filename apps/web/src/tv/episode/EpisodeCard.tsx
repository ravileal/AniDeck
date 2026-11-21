import type { CSSProperties, ReactElement } from 'react';
import type { EpisodeCardAction } from './actions';
import { actionsFor } from './actions';
import type { EpisodeCardState, EpisodeProgress } from './state';

/**
 * The episode card, presentational (`docs/plans/episode-item-refactor.md` §2.1).
 *
 * It renders one `EpisodeCardState` and nothing else: no fetch, no cache, no clock, no timer —
 * the only moving part it wears is the visual ring the caller hands it (`ringPercent`). Every
 * control it prints comes from `actionsFor(state)`, so the set of buttons of a row is decided in
 * exactly one place and a kind can never fall through to "no button at all": every kind renders an
 * explanation, and seven of eight also render at least one control.
 *
 * A control whose handler is missing is rendered **disabled** rather than hidden: the viewer sees
 * what the row offers even while the screen is still wiring it up, and a test can tell "absent"
 * from "not mounted yet" without reading styles.
 */

export type EpisodeCardHandlers = Partial<Record<EpisodeCardAction, () => void>>;

export interface EpisodeCardProps {
  state: EpisodeCardState;
  /** The visible name of the episode, e.g. `S04E01 · O primeiro dia` — reused by every aria label. */
  title: string;
  handlers?: EpisodeCardHandlers;
  /** Fill of the visual ring, 0–100; `null` when there is nothing to wait on. Painting only. */
  ringPercent?: number | null;
}

/** The word printed on the control (the old card was icon-only; the new one is not). */
const ACTION_LABELS: Readonly<Record<EpisodeCardAction, string>> = Object.freeze({
  play: 'Assistir',
  download: 'Baixar',
  cancel: 'Cancelar',
  delete: 'Excluir',
  undo: 'Desfazer',
  retry: 'Tentar de novo',
});

/** What a reader hears when the ring stands on a control (same grammar as the live screen). */
const accessibleName = (
  action: EpisodeCardAction,
  state: EpisodeCardState,
  title: string,
): string => {
  switch (action) {
    case 'play':
      return state.kind === 'downloading'
        ? `Assistir enquanto baixa ${title} · ${state.percent}%`
        : `Assistir ${title}`;
    case 'download':
      return `Baixar ${title}`;
    case 'cancel':
      return `Cancelar o download de ${title}`;
    case 'delete':
      return `Excluir o arquivo de ${title}`;
    case 'undo':
      return `Desfazer a remoção de ${title}: baixa o episódio de novo`;
    case 'retry':
      return `Tentar de novo ${title}`;
  }
};

const roundPercent = (value: number): number => Math.min(100, Math.max(0, Math.round(value)));

/** The api's progress row in one word: watched, started, or untouched. */
const progressText = (progress: EpisodeProgress | undefined): string => {
  if (progress === undefined) return 'Pronto para assistir';
  if (progress.watched === true) return 'Assistido';
  if (!Number.isFinite(progress.durationSeconds) || progress.durationSeconds <= 0) {
    return 'Pronto para assistir';
  }
  const percent = roundPercent((progress.positionSeconds / progress.durationSeconds) * 100);
  return percent <= 0 ? 'Pronto para assistir' : `${percent}% assistido`;
};

/**
 * The one sentence the card always prints. It is what keeps `removing` (busy) and `upcoming`
 * honest — they grant no action, and a card without a control and without a reason is the defect
 * this refactor exists to remove.
 */
const explanationOf = (state: EpisodeCardState): string => {
  switch (state.kind) {
    case 'upcoming':
      return 'Em breve';
    case 'unavailable':
      return 'Sem lançamento para baixar';
    case 'missing':
      return 'Sem arquivo';
    case 'preparing':
      return state.note ?? 'Preparando o download…';
    case 'downloading':
      return `Baixando… ${state.percent}%`;
    case 'downloaded':
      return progressText(state.progress);
    case 'removing':
      return state.undoOpen ? 'Removido · desfazer disponível' : 'Removendo o arquivo…';
    case 'failed':
      return `Falhou: ${state.reason}`;
  }
};

export function EpisodeCard({
  state,
  title,
  handlers = {},
  ringPercent = null,
}: EpisodeCardProps): ReactElement {
  const actions = actionsFor(state);
  const busy = state.kind === 'removing' && state.busy;

  return (
    <article
      className="episode-card"
      data-episode-state={state.kind}
      aria-busy={busy ? 'true' : undefined}
    >
      <span className="episode-card-title">{title}</span>
      <span className="episode-card-explanation" data-episode-explanation>
        {explanationOf(state)}
      </span>
      {actions.length === 0 ? null : (
        <div className="episode-card-actions" role="group" aria-label={`Ações de ${title}`}>
          {actions.map((action) => {
            const handle = handlers[action];
            return (
              <button
                key={action}
                type="button"
                className="episode-card-action"
                data-action={action}
                aria-label={accessibleName(action, state, title)}
                disabled={handle === undefined}
                onClick={handle === undefined ? undefined : () => handle()}
              >
                {ACTION_LABELS[action]}
              </button>
            );
          })}
        </div>
      )}
      {ringPercent === null ? null : (
        <span
          className="episode-card-ring"
          data-ring-percent={String(ringPercent)}
          style={{ ['--episode-ring']: String(ringPercent) } as CSSProperties}
          aria-hidden="true"
        />
      )}
    </article>
  );
}
