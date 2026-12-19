import type { CSSProperties, ReactElement } from 'react';
import { isMoving, transferSentence } from '../../../api/transfer';
import { failureCopy, UNVERIFIED_COPY } from '../copy';
import type { EpisodeCardAction } from '../actions';
import { actionsFor } from '../actions';
import type { EpisodeProgress, EpisodeCardState } from '../state';
import type { EpisodeCardHandlers } from './types';

/**
 * The generic skin of the episode card: one sentence, the action table's buttons, and the ring.
 *
 * It is the skin the wave-2 suite asserts. It decides nothing: the words come from the state (or
 * from `copy.ts` for a failure), the buttons from `actionsFor(state)`, and every control whose
 * handler is missing is rendered **disabled** rather than hidden — the viewer sees what the row
 * offers even while the screen is still wiring it up, and a test can tell "absent" from "not
 * mounted yet" without reading styles.
 */

/** The word printed on the control (the old card was icon-only; the new one is not). */
const ACTION_LABELS: Readonly<Record<EpisodeCardAction, string>> = Object.freeze({
  play: 'Assistir',
  download: 'Baixar',
  cancel: 'Cancelar',
  delete: 'Excluir',
  info: 'Por que falhou',
  retry: 'Tentar de novo',
  monitor: 'Monitorar',
});

/** What a reader hears when the ring stands on a control (same grammar as the live screen). */
const accessibleName = (
  action: EpisodeCardAction,
  state: EpisodeCardState,
  title: string,
): string => {
  switch (action) {
    case 'play':
      // "Enquanto baixa" is a claim about a transfer: only the client's own sample may make it.
      return state.kind === 'downloading' && isMoving(state.transfer)
        ? `Assistir enquanto baixa ${title} · ${state.percent}%`
        : `Assistir ${title}`;
    case 'download':
      return `Baixar ${title}`;
    case 'cancel':
      return `Cancelar o download de ${title}`;
    case 'delete':
      return `Excluir o arquivo de ${title}`;
    case 'info':
      return `Por que ${title} falhou`;
    case 'retry':
      return `Tentar de novo ${title}`;
    case 'monitor':
      return state.kind === 'upcoming' && state.monitored === true
        ? `Parar de monitorar ${title}`
        : `Monitorar ${title}`;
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
 * The one sentence the generic card always prints. It is what keeps `removing` (busy) and
 * `upcoming` honest — they grant no action, and a card without a control and without a reason is
 * the defect this refactor exists to remove.
 *
 * A failure prints the viewer's sentence, never the api's code (T83 §4).
 */
const explanationOf = (state: EpisodeCardState): string => {
  switch (state.kind) {
    case 'upcoming':
      return state.note;
    case 'unavailable':
      return 'Sem lançamento para baixar';
    case 'missing':
      return 'Sem arquivo';
    case 'unanswered':
      // Spec 58: neutral verification/retry row — never "pronto"/success without ready+enabled.
      return UNVERIFIED_COPY;
    case 'preparing':
      return state.note ?? 'Aguardando o download começar…';
    case 'downloading':
      return transferSentence(state.transfer) ?? `Baixando… ${state.percent}%`;
    case 'downloaded':
      return progressText(state.progress);
    case 'removing':
      return state.undoOpen ? 'Removido · desfazer disponível' : 'Removendo o arquivo…';
    case 'failed':
      return failureCopy(state.reason);
  }
};

/** The action buttons of the plain skin, from the table's grants. */
function PlainActions({
  state,
  name,
  handlers,
}: {
  state: EpisodeCardState;
  name: string;
  handlers: EpisodeCardHandlers;
}): ReactElement | null {
  const actions = actionsFor(state);
  if (actions.length === 0) return null;

  return (
    <div className="episode-card-actions" role="group" aria-label={`Ações de ${name}`}>
      {actions.map((action) => {
        const handle = handlers[action];
        return (
          <button
            key={action}
            type="button"
            className="episode-card-action"
            data-action={action}
            aria-label={accessibleName(action, state, name)}
            disabled={handle === undefined}
            onClick={handle === undefined ? undefined : () => handle()}
          >
            {ACTION_LABELS[action]}
          </button>
        );
      })}
    </div>
  );
}

export interface PlainEpisodeCardProps {
  state: EpisodeCardState;
  title?: string;
  handlers?: EpisodeCardHandlers;
  ringPercent?: number | null;
}

/** The plain card: sentence, buttons, ring. */
export function PlainEpisodeCard({
  state,
  title,
  handlers = {},
  ringPercent = null,
}: PlainEpisodeCardProps): ReactElement {
  const busy = state.kind === 'removing' && state.busy;
  const name = title ?? 'Episódio';

  return (
    <article
      className="episode-card"
      data-episode-state={state.kind}
      data-reason={state.kind === 'failed' ? state.reason : undefined}
      aria-busy={busy ? 'true' : undefined}
    >
      <span className="episode-card-title">{name}</span>
      <span className="episode-card-explanation" data-episode-explanation>
        {explanationOf(state)}
      </span>
      <PlainActions state={state} name={name} handlers={handlers} />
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
