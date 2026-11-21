import { forwardRef } from 'react';
import type { CSSProperties, ReactElement } from 'react';
import { failureCopy } from './copy';
import type { EpisodeCardAction } from './actions';
import { actionsFor } from './actions';
import type { EpisodeDisplay } from './display';
import type { EpisodeCardState, EpisodeProgress } from './state';

/**
 * The episode card, presentational (`docs/plans/episode-item-refactor.md` §2.1).
 *
 * It renders one `EpisodeCardState` and nothing else: no fetch, no cache, no clock, no timer — the
 * only moving part it wears is the visual ring the caller hands it (`ringPercent`). Every control it
 * prints comes from `actionsFor(state)`, so the set of buttons of a row is decided in exactly one
 * place and a kind can never fall through to "no button at all": every kind renders an explanation,
 * and most of them also render at least one control.
 *
 * A control whose handler is missing is rendered **disabled** rather than hidden: the viewer sees
 * what the row offers even while the screen is still wiring it up, and a test can tell "absent" from
 * "not mounted yet" without reading styles.
 *
 * ## Two skins, one decision
 *
 * The default skin (`episode-card`) is the generic one the wave-2 suite asserts. The `still` skin is
 * the television's own row — the same union and the same action table, painted as the season list a
 * viewer on a sofa reads: a still, a circle, a seal and three icon corners. It exists because
 * `TvSeriesPage` must stop deciding buttons inside itself while keeping the paint the TV already
 * approved; a second card component would have been the fork this refactor is against.
 *
 * ## What it does *not* decide (T83 §6)
 *
 * Since the review that rejected the first bundle, the card no longer takes eighteen loose fields and
 * a sentence from the screen. It paints one `EpisodeDisplay` (`display.ts`), which already carries
 * the words, the tone, the date of a future episode, the human sentence of a failure and the ring's
 * fill. The only things the screen adds on top are the ring's own markers — where the focus is, what
 * the last press is doing — and they are passed as `focus`, never as copy.
 */

export type EpisodeCardHandlers = Partial<Record<EpisodeCardAction, () => void>>;

/** The ring's markers: where the focus is, and what the last press is doing. */
export interface EpisodeCardFocus {
  /** The ring is standing on this row. */
  focused?: boolean;
  /** The corner the ring is standing on inside this row (T81), already resolved by the screen. */
  subfocus?: 'download' | 'cancel' | 'delete' | null;
  /** The first press asked for the deletion: the trash is the question, and its glyph is a check. */
  armed?: boolean;
  /** The cancellation asks first: the row prints the question instead of its own sentence. */
  confirming?: boolean;
  /** What the screen is doing to this row right now (its own spinner and tone). */
  pending?: 'none' | 'queuing' | 'waiting' | 'error';
}

export interface EpisodeCardProps {
  state: EpisodeCardState;
  /** The visible name of the episode, e.g. `S04E01 · O primeiro dia` — reused by every aria label. */
  title?: string;
  handlers?: EpisodeCardHandlers;
  /** Fill of the visual ring, 0–100; `null` when there is nothing to wait on. Painting only. */
  ringPercent?: number | null;
  /** When set, the card paints the TV still instead of the generic block. */
  display?: EpisodeDisplay;
  /** The series name, for the trash's own sentence (`Excluir o arquivo de S04E02 · … · Tokyo`). */
  seriesTitle?: string;
  /** The ring's markers; absent means "nothing is focused and nothing is pending". */
  focus?: EpisodeCardFocus;
  onPointerDown?: () => void;
  onClick?: () => void;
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
      // The file is there and nobody answered for it yet: no failure to report.
      return 'Pronto para assistir';
    case 'preparing':
      return state.note ?? 'Preparando o download…';
    case 'downloading':
      return `Baixando… ${state.percent}%`;
    case 'downloaded':
      return progressText(state.progress);
    case 'removing':
      return state.undoOpen ? 'Removido · desfazer disponível' : 'Removendo o arquivo…';
    case 'failed':
      return failureCopy(state.reason);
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
 * The circle on a still (S2, pedido 5) — what replaced `assistido`, `faltam 12 min` and
 * `não iniciado` on the screen.
 *
 * Four faces and one ring: a check (watched, ring full), the minutes watched (in progress, ring at
 * the watched share), the total minutes (never started, ring empty) and a stopwatch (not aired yet,
 * ring empty). Everything a viewer needs in a word goes to `title` and to the still's `aria-label`;
 * what stays in the room is a shape that can be read from the sofa.
 *
 * While the episode is downloading the circle keeps the play glyph and its ring becomes the
 * **download share** (`ringPercent`, pushed by the queue stream): the still still opens the player —
 * watching while it downloads is the point — and the number is spoken, never printed as a second
 * line on the row.
 *
 * The fill is a CSS custom property (`--tv-ring`) and the stylesheet turns it into a
 * `conic-gradient`, so the number is the only thing React knows and the arc is the paint's business.
 */
function EpisodeOrbView({ display }: { display: EpisodeDisplay }): ReactElement {
  const { orb } = display;
  const downloading = display.downloadingOrb;
  const percent = display.ringPercent;
  const label = downloading ? `Assistir enquanto baixa · ${percent}%` : orb.label;
  return (
    <span
      className="tv-series-orb"
      data-tv-orb={downloading ? 'download' : orb.variant}
      data-ring-percent={String(percent)}
      data-partial={orb.partial ? 'true' : 'false'}
      style={{ ['--tv-ring']: String(percent) } as CSSProperties}
      title={label}
      aria-label={downloading ? label : undefined}
      aria-hidden={downloading ? undefined : 'true'}
    >
      <span className="tv-series-orb-ring" />
      <span className="tv-series-orb-face">
        {orb.variant === 'watched' ? (
          <svg className="tv-series-orb-glyph" viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M5 12.5 10 17.5 19 7"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        ) : orb.variant === 'soon' ? (
          <svg className="tv-series-orb-glyph" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="13" r="7.4" fill="none" stroke="currentColor" strokeWidth="2.2" />
            <path
              d="M10 2.6h4M12 9.6v3.8l2.4 1.7"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
          </svg>
        ) : orb.minutes === null ? (
          <svg className="tv-series-orb-glyph" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M9 6.5 18 12 9 17.5Z" fill="currentColor" />
          </svg>
        ) : (
          <>
            <span className="tv-series-orb-minutes">{orb.partial ? '<1' : orb.minutes}</span>
            <span className="tv-series-orb-unit">m</span>
          </>
        )}
      </span>
    </span>
  );
}

/** The thumbnail (or its fallback box) and the watched bar under it. Painter only. */
function EpisodeThumb({ display }: { display: EpisodeDisplay }): ReactElement {
  return (
    <span className="tv-series-thumb">
      {display.thumbUrl === null ? (
        <span className="tv-series-thumb-fallback" aria-hidden="true">
          {display.number}
        </span>
      ) : (
        <img
          className="tv-series-thumb-image"
          src={display.thumbUrl}
          alt=""
          loading="lazy"
          data-tv-thumb
        />
      )}
      {display.progressPercent === null ? null : (
        <span
          className="tv-series-thumb-bar"
          style={{ width: `${display.progressPercent}%` }}
          data-tv-progress
        />
      )}
    </span>
  );
}

/**
 * The still's own name for each verb. It is a *label* table, not a decision: which verbs exist was
 * already answered by `actionsFor`, and this only says how the TV writes them.
 */
const stillButton = (
  action: EpisodeCardAction,
  state: EpisodeCardState,
  display: EpisodeDisplay,
  seriesTitle: string | undefined,
  focus: EpisodeCardFocus,
  handlers: EpisodeCardHandlers,
): ReactElement | null => {
  const code = display.code;
  /** The pointer is the same press the remote makes: one verb, one call, no bubbling to the row. */
  const press = (event: { stopPropagation: () => void }): void => {
    event.stopPropagation();
    handlers[action]?.();
  };
  const series = seriesTitle === undefined ? '' : ` · ${seriesTitle}`;
  switch (action) {
    case 'download':
    case 'retry':
      return (
        <button
          key={action}
          type="button"
          className="tv-series-download"
          data-download-id={display.key}
          data-retry={action === 'retry' ? 'true' : undefined}
          data-download-focused={focus.subfocus === 'download' ? 'true' : 'false'}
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
          data-cancel-id={display.key}
          data-cancel-confirm={focus.confirming === true ? 'true' : 'false'}
          data-cancel-focused={focus.subfocus === 'cancel' ? 'true' : 'false'}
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
          data-delete-id={display.key}
          data-delete-focused={focus.subfocus === 'delete' ? 'true' : 'false'}
          data-delete-armed={focus.armed === true ? 'true' : 'false'}
          data-delete-busy="false"
          tabIndex={-1}
          onClick={press}
          aria-label={
            focus.armed === true
              ? `Confirmar a exclusão do arquivo de ${code} · ${display.title}${series}`
              : `Excluir o arquivo de ${code} · ${display.title}${series}`
          }
          title={
            focus.armed === true
              ? 'OK de novo confirma a exclusão'
              : `Excluir o arquivo de ${code}${series}`
          }
        >
          {focus.armed === true ? <ConfirmGlyph /> : <DeleteGlyph />}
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
  { state, display, seriesTitle, focus = {}, handlers = {}, onPointerDown, onClick },
  ref,
): ReactElement | null {
  if (display === undefined) return null;
  const actions = actionsFor(state);
  const removing = state.kind === 'removing';
  const pending = focus.pending ?? 'none';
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
          data-delete-id={display.key}
          data-delete-focused={focus.subfocus === 'delete' ? 'true' : 'false'}
          data-delete-armed="false"
          data-delete-busy="true"
          disabled
          aria-busy="true"
          tabIndex={-1}
          aria-label={`Excluindo o arquivo de ${display.code}…`}
        >
          <span className="tv-series-delete-glyph-icon">
            <DeleteGlyph />
          </span>
          <span className="tv-series-delete-ring" aria-hidden="true" />
        </button>,
      ]
    : actions.map((action) => stillButton(action, state, display, seriesTitle, focus, handlers));

  return (
    <div
      className="tv-series-item"
      role="button"
      data-tv-card
      data-card-id={display.key}
      data-episode-state={state.kind}
      data-focused={focus.focused === true ? 'true' : 'false'}
      data-subfocus={focus.subfocus === null || focus.subfocus === undefined ? 'false' : 'true'}
      data-playable={actions.includes('play') ? 'true' : 'false'}
      data-pending={pending}
      /* The failure's own code, for the log and for a test — never for the viewer (T83 §4). */
      data-reason={state.kind === 'failed' ? state.reason : undefined}
      aria-busy={removing || spinning ? true : undefined}
      tabIndex={-1}
      ref={ref}
      onPointerDown={onPointerDown}
      onClick={onClick}
      aria-label={display.label}
    >
      <EpisodeThumb display={display} />

      <span className="tv-series-item-body">
        <span className="tv-series-item-code">{display.code}</span>
        <span className="tv-series-item-title">{display.title}</span>
        <span className="tv-series-item-meta">
          {display.seal === null ? null : (
            <span className="tv-series-seal" data-tone={display.seal.tone}>
              {display.seal.label}
            </span>
          )}
          {spinning ? <span className="tv-series-spinner" aria-hidden="true" /> : null}
          {undoOpen ? (
            <button
              type="button"
              className="tv-series-undo-band"
              data-tv-undo-hint
              tabIndex={-1}
              aria-label={`Desfazer a remoção de ${display.code}: baixa o episódio de novo`}
              title="Desfazer baixa o episódio de novo"
              onClick={(event) => {
                event.stopPropagation();
                handlers.undo?.();
              }}
            >
              removido
              <span className="tv-series-undo-band-action">desfazer</span>
            </button>
          ) : removing ? null : display.note !== null ? (
            // The sentence is the display's (T83 §6): pending press, the cancellation's question,
            // the row's own copy or a failure in plain Portuguese — the card decides none of them.
            <span
              className="tv-series-item-state"
              data-tone={display.noteTone}
              data-tv-soon={display.noteTone === 'soon' ? 'true' : undefined}
              data-tv-confirm={focus.confirming === true ? 'true' : undefined}
            >
              {display.note}
            </span>
          ) : null}
        </span>
        {display.detail === null ? null : (
          <span className="tv-series-item-detail" data-tv-detail>
            {display.detail}
          </span>
        )}
      </span>

      <EpisodeOrbView display={display} />

      {corners}
    </div>
  );
});

export const EpisodeCard = forwardRef<HTMLDivElement, EpisodeCardProps>(
  function EpisodeCard(props, ref): ReactElement {
    const { state, title, handlers = {}, ringPercent = null, display } = props;
    if (display !== undefined) {
      return <StillCard ref={ref} {...props} handlers={handlers} />;
    }

    const actions = actionsFor(state);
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
        {actions.length === 0 ? null : (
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
  },
);
