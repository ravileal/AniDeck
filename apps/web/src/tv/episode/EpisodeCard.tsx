import { forwardRef } from 'react';
import type { CSSProperties, ReactElement, ReactNode } from 'react';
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
 * explanation, and most of them also render at least one control.
 *
 * A control whose handler is missing is rendered **disabled** rather than hidden: the viewer sees
 * what the row offers even while the screen is still wiring it up, and a test can tell "absent"
 * from "not mounted yet" without reading styles.
 *
 * ## Two skins, one decision
 *
 * The default skin (`episode-card`) is the generic one the wave-2 suite asserts. The `still` skin is
 * the television's own row — the same union and the same action table, painted as the season list a
 * viewer on a sofa reads: a still, a circle, a seal and three icon corners. It exists because
 * `TvSeriesPage` must stop deciding buttons inside itself while keeping the paint the TV already
 * approved; a second card component would have been the fork this refactor is against. The screen
 * supplies only the still's artwork (`media`, `orb`, `seal`) and the ring's markers; the verbs are
 * still `actionsFor(state)`, never a boolean the caller passes.
 */

export type EpisodeCardHandlers = Partial<Record<EpisodeCardAction, () => void>>;

/** The TV markers and slots of the `still` skin — everything the ring and the stylesheet need. */
export interface EpisodeCardStill {
  /** The row's identity: `data-card-id`, and the id of each control so the ring can address it. */
  episodeKey: string;
  /** `S04E01`, printed above the title and used in every accessible name. */
  code: string;
  /** The series name, for the trash's own sentence (`Excluir o arquivo de S04E02 · … · Tokyo`). */
  seriesTitle?: string;
  /** The card's whole accessible sentence. */
  label: string;
  focused?: boolean;
  /** The corner the ring is standing on inside this row (T81), already resolved by the screen. */
  subfocus?: 'download' | 'cancel' | 'delete' | null;
  /** The first press asked for the deletion: the trash is the question, and its glyph is a check. */
  armed?: boolean;
  /** The cancellation asks first: the row prints the question instead of its own sentence. */
  confirming?: boolean;
  /** What the screen is doing to this row right now (its own spinner and tone). */
  pending?: 'none' | 'queuing' | 'waiting' | 'error';
  /** The sentence of the action in flight (`Baixando…`, `Preparando o player…`, a refusal). */
  pendingNote?: string | null;
  /** The row's own sentence, when it has one (`Assistir enquanto baixa`, `Baixando…`, `Em breve`). */
  note?: string | null;
  /** The tone of {@link note}, as the stylesheet knows it. */
  noteTone?: 'progress' | 'danger' | 'soon' | 'action';
  /** A refused action's reason, on its own line under the row. */
  detail?: string | null;
  seal?: { label: string; tone: 'success' | 'warning' | 'neutral' } | null;
  /** The thumbnail (or its fallback box), painted by the screen. */
  media?: ReactNode;
  /** The circle that replaces the state words, painted by the screen. */
  orb?: ReactNode;
  onPointerDown?: () => void;
  onClick?: () => void;
}

export interface EpisodeCardProps {
  state: EpisodeCardState;
  /** The visible name of the episode, e.g. `S04E01 · O primeiro dia` — reused by every aria label. */
  title: string;
  handlers?: EpisodeCardHandlers;
  /** Fill of the visual ring, 0–100; `null` when there is nothing to wait on. Painting only. */
  ringPercent?: number | null;
  /** When set, the card paints the TV still instead of the generic block. */
  still?: EpisodeCardStill;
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
 * The one sentence the generic card always prints. It is what keeps `removing` (busy) and
 * `upcoming` honest — they grant no action, and a card without a control and without a reason is
 * the defect this refactor exists to remove.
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

/* --- the still skin's icons (the shapes the TV already ships) ---------------- */

const DownloadGlyph = (): ReactElement => (
  <svg className="tv-series-download-glyph" viewBox="0 0 24 24" aria-hidden="true">
    <path
      d="M12 4.5v9.5m0 0 3.6-3.6M12 14l-3.6-3.6M5.5 18.5h13"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const DeleteGlyph = (): ReactElement => (
  <svg className="tv-series-delete-glyph" viewBox="0 0 24 24" aria-hidden="true">
    <path
      d="M4.5 7h15M9.5 7V4.8h5V7M7 7l.9 12.2h8.2L17 7M10.2 10.5v5.2M13.8 10.5v5.2"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const ConfirmGlyph = (): ReactElement => (
  <svg className="tv-series-delete-glyph" viewBox="0 0 24 24" aria-hidden="true">
    <path
      d="M5 12.5 10 17.5 19 7"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const StopGlyph = (): ReactElement => (
  <svg className="tv-series-cancel-glyph" viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="8.4" fill="none" stroke="currentColor" strokeWidth="1.9" />
    <path
      d="M8.6 15.4 15.4 8.6"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
    />
  </svg>
);

/**
 * The still's own name for each verb. It is a *label* table, not a decision: which verbs exist was
 * already answered by `actionsFor`, and this only says how the TV writes them.
 */
const stillButton = (
  action: EpisodeCardAction,
  state: EpisodeCardState,
  still: EpisodeCardStill,
  title: string,
  handlers: EpisodeCardHandlers,
): ReactElement | null => {
  const code = still.code;
  /** The pointer is the same press the remote makes: one verb, one call, no bubbling to the row. */
  const press = (event: { stopPropagation: () => void }): void => {
    event.stopPropagation();
    handlers[action]?.();
  };
  const series = still.seriesTitle === undefined ? '' : ` · ${still.seriesTitle}`;
  switch (action) {
    case 'download':
    case 'retry':
      return (
        <button
          key={action}
          type="button"
          className="tv-series-download"
          data-download-id={still.episodeKey}
          data-retry={action === 'retry' ? 'true' : undefined}
          data-download-focused={still.subfocus === 'download' ? 'true' : 'false'}
          tabIndex={-1}
          onClick={press}
          aria-label={action === 'retry' ? `Tentar de novo ${code}` : `Baixar ${code}`}
        >
          <DownloadGlyph />
        </button>
      );
    case 'cancel':
      return (
        <button
          key={action}
          type="button"
          className="tv-series-cancel"
          data-cancel-id={still.episodeKey}
          data-cancel-confirm={still.confirming === true ? 'true' : 'false'}
          data-cancel-focused={still.subfocus === 'cancel' ? 'true' : 'false'}
          tabIndex={-1}
          onClick={press}
          aria-label={`Cancelar o download de ${code}`}
          title={`Cancelar o download de ${code}`}
        >
          <StopGlyph />
        </button>
      );
    case 'delete':
      return (
        <button
          key={action}
          type="button"
          className="tv-series-delete"
          data-delete-id={still.episodeKey}
          data-delete-focused={still.subfocus === 'delete' ? 'true' : 'false'}
          data-delete-armed={still.armed === true ? 'true' : 'false'}
          data-delete-busy="false"
          tabIndex={-1}
          onClick={press}
          aria-label={
            still.armed === true
              ? `Confirmar a exclusão do arquivo de ${code} · ${title}${series}`
              : `Excluir o arquivo de ${code} · ${title}${series}`
          }
          title={
            still.armed === true
              ? 'OK de novo confirma a exclusão'
              : `Excluir o arquivo de ${code}${series}`
          }
        >
          {still.armed === true ? <ConfirmGlyph /> : <DeleteGlyph />}
        </button>
      );
    case 'undo':
      // The band, not a corner: it is how the removed row offers the second chance (T70).
      return (
        <button
          key={action}
          type="button"
          className="tv-series-undo-band"
          data-tv-undo-hint
          tabIndex={-1}
          onClick={press}
          aria-label={`Desfazer a remoção de ${code}: baixa o episódio de novo`}
          title="Desfazer baixa o episódio de novo"
        >
          removido
          <span className="tv-series-undo-band-action">desfazer</span>
        </button>
      );
    case 'play':
      // The still itself is the play control (T40 §1): a second button for it would be two targets.
      return null;
  }
};

/** The row as the television paints it: still, circle, seal, sentence and the action corners. */
const StillCard = forwardRef<HTMLDivElement, EpisodeCardProps>(function StillCard(
  { state, title, handlers = {}, still },
  ref,
): ReactElement | null {
  if (still === undefined) return null;
  const actions = actionsFor(state);
  const removing = state.kind === 'removing';
  const pending = still.pending ?? 'none';
  const spinning = pending === 'queuing' || pending === 'waiting';
  const undoOpen = state.kind === 'removing' && state.undoOpen;

  /*
   * The removal owns the trash for its whole length (T74): the file is already gone from the read
   * halfway through, so the control that carries the wait cannot come from the action table — it is
   * the removal's own marker, non-interactive, with the ring in its border.
   */
  const corners = removing
    ? [
        <button
          key="removal"
          type="button"
          className="tv-series-delete"
          data-delete-id={still.episodeKey}
          data-delete-focused={still.subfocus === 'delete' ? 'true' : 'false'}
          data-delete-armed="false"
          data-delete-busy="true"
          disabled
          aria-busy="true"
          tabIndex={-1}
          aria-label={`Excluindo o arquivo de ${still.code}…`}
        >
          <span className="tv-series-delete-glyph-icon">
            <DeleteGlyph />
          </span>
          <span className="tv-series-delete-ring" aria-hidden="true" />
        </button>,
      ]
    : actions.map((action) => stillButton(action, state, still, title, handlers));

  return (
    <div
      className="tv-series-item"
      role="button"
      data-tv-card
      data-card-id={still.episodeKey}
      data-episode-state={state.kind}
      data-focused={still.focused === true ? 'true' : 'false'}
      data-subfocus={still.subfocus === null || still.subfocus === undefined ? 'false' : 'true'}
      data-playable={actions.includes('play') ? 'true' : 'false'}
      data-pending={pending}
      aria-busy={removing || spinning ? true : undefined}
      tabIndex={-1}
      ref={ref}
      onPointerDown={still.onPointerDown}
      onClick={still.onClick}
      aria-label={still.label}
    >
      <span className="tv-series-thumb">{still.media}</span>

      <span className="tv-series-item-body">
        <span className="tv-series-item-code">{still.code}</span>
        <span className="tv-series-item-title">{title}</span>
        <span className="tv-series-item-meta">
          {still.seal === null || still.seal === undefined ? null : (
            <span className="tv-series-seal" data-tone={still.seal.tone}>
              {still.seal.label}
            </span>
          )}
          {spinning ? <span className="tv-series-spinner" aria-hidden="true" /> : null}
          {undoOpen ? (
            <button
              type="button"
              className="tv-series-undo-band"
              data-tv-undo-hint
              tabIndex={-1}
              aria-label={`Desfazer a remoção de ${still.code}: baixa o episódio de novo`}
              title="Desfazer baixa o episódio de novo"
              onClick={(event) => {
                event.stopPropagation();
                handlers.undo?.();
              }}
            >
              removido
              <span className="tv-series-undo-band-action">desfazer</span>
            </button>
          ) : removing ? null : still.pendingNote !== null && still.pendingNote !== undefined ? (
            // T53: what this very press is doing wins over the row's own copy — the spinner's
            // sentence and a refused action's reason are the most recent truth on the row.
            <span
              className="tv-series-item-state"
              data-tone={pending === 'error' ? 'danger' : 'progress'}
            >
              {still.pendingNote}
            </span>
          ) : still.confirming === true ? (
            // The destructive half of T40 §5: a second OK is the confirmation, ← backs out.
            <span className="tv-series-item-state" data-tone="danger" data-tv-confirm>
              Cancelar o download? OK confirma
            </span>
          ) : still.note !== null && still.note !== undefined ? (
            <span
              className="tv-series-item-state"
              data-tone={still.noteTone ?? 'action'}
              data-tv-soon={still.noteTone === 'soon' ? 'true' : undefined}
            >
              {still.note}
            </span>
          ) : null}
        </span>
        {still.detail === null || still.detail === undefined ? null : (
          <span className="tv-series-item-detail" data-tv-detail>
            {still.detail}
          </span>
        )}
      </span>

      {still.orb}

      {corners}
    </div>
  );
});

export const EpisodeCard = forwardRef<HTMLDivElement, EpisodeCardProps>(function EpisodeCard(
  { state, title, handlers = {}, ringPercent = null, still },
  ref,
): ReactElement {
  if (still !== undefined) {
    return <StillCard ref={ref} state={state} title={title} handlers={handlers} still={still} />;
  }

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
});
