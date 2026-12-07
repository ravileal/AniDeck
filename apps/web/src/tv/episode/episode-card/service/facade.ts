import type { TransferKind } from '../../../../api/transfer';
import type { EpisodeCardAction } from '../../actions';
import type { EpisodeStatusTag } from '../../statusTag';
import { STATE_ACTION_CONFIG } from '../still/double-button/stateActionConfig';
import type {
  EpisodeActionSlotConfig,
  EpisodeActionSlotPhase,
} from '../still/double-button/stateActionConfig';
import type { EpisodeCardHandlers } from '../types';
import { evaluate, InvalidTransitionError } from './evaluator';
import type { EpisodeActionSlotName } from './evaluator';
import type { EpisodeActionState } from './state';

/**
 * The facade: the only contact the card components have with the action rules.
 *
 * `getCardConfig` reads the fixed table and interpolates the episode's own data — the spoken
 * labels, the ring each corner wears (the derivation `cancelRingOf` already made in the still),
 * and the `data-*` markers the stylesheet and the specs read. `press` validates through the
 * evaluator first and only then delegates to the screen's handler: an invalid press is caught at
 * this border, kept in `lastError`, and never reaches a handler. Components paint what this facade
 * hands them; they never call the API and never decide a permission.
 */

export type EpisodeActionRing =
  | { kind: 'none' }
  | { kind: 'spinner'; className: string }
  | { kind: 'progress'; percent: number; className: string };

export interface EpisodeActionSlotSpec extends EpisodeActionSlotConfig {
  /** The accessible name, interpolated from code/title/series; `null` where the slot has no verb. */
  label: string | null;
  title?: string;
  ring: EpisodeActionRing;
  data: Readonly<Record<string, string | undefined>>;
  ariaBusy?: 'true' | 'false';
  /** The corner's own class where one exists today; the orb owns `play`/`retry`, so they carry none. */
  className: string | null;
}

export interface EpisodeCardActionConfig {
  primary: EpisodeActionSlotSpec;
  secondary: EpisodeActionSlotSpec;
  tag: EpisodeStatusTag | null;
  orb: string;
}

export type EpisodePressResult = { ok: true } | { ok: false; error: InvalidTransitionError };

/** Transfer kinds with no usable sample — the same set `cancelRingOf` reads in the still. */
const NO_SAMPLE: ReadonlySet<TransferKind> = new Set([
  'queued',
  'not_started',
  'undetermined',
  'absent',
]);

const flag = (value: boolean): 'true' | 'false' => (value ? 'true' : 'false');
const seriesSuffix = (state: EpisodeActionState): string =>
  state.seriesTitle === undefined ? '' : ` · ${state.seriesTitle}`;
const isRemovingMarker = (state: EpisodeActionState, slot: EpisodeActionSlotName): boolean =>
  state.state === 'removing' && slot === 'secondary';

/** The cancel corner's ring: spinner while waiting or unsampled, the known share otherwise. */
function cancelRing(state: EpisodeActionState): EpisodeActionRing {
  const spinner: EpisodeActionRing = { kind: 'spinner', className: 'tv-series-cancel-ring' };
  if (state.state === 'cancel-pending') return spinner;
  if (state.state === 'cancel-confirming') return { kind: 'none' };
  if (state.state === 'preparing' || state.origin === 'preparing') return spinner;
  if (state.transferKind === undefined || NO_SAMPLE.has(state.transferKind)) return spinner;
  if (state.percent === null) return spinner;
  return { kind: 'progress', percent: state.percent, className: 'tv-series-cancel-progress' };
}

function ringFor(
  state: EpisodeActionState,
  slot: EpisodeActionSlotName,
  spec: EpisodeActionSlotConfig,
): EpisodeActionRing {
  if (isRemovingMarker(state, slot)) return { kind: 'spinner', className: 'tv-series-delete-ring' };
  if (spec.action === 'cancel') return cancelRing(state);
  if (spec.action === 'download' && spec.phase === 'pending')
    return { kind: 'spinner', className: 'tv-series-download-ring' };
  if (spec.action === 'monitor' && spec.phase === 'pending')
    return { kind: 'spinner', className: 'tv-series-monitor-ring' };
  return { kind: 'none' };
}

function labelFor(
  state: EpisodeActionState,
  slot: EpisodeActionSlotName,
  spec: EpisodeActionSlotConfig,
  ring: EpisodeActionRing,
): string | null {
  if (isRemovingMarker(state, slot)) return `Excluindo o arquivo de ${state.code}…`;
  switch (spec.action) {
    case 'play':
      if (state.state === 'watch-pending') return 'Preparando o player…';
      return state.transferKind === 'moving' && state.percent !== null
        ? `Assistir enquanto baixa ${state.title} · ${state.percent}%`
        : `Assistir ${state.title}`;
    case 'download':
      return `Baixar ${state.code}`;
    case 'cancel':
      return `Cancelar o download de ${state.code}${ring.kind === 'progress' ? ` · ${ring.percent}%` : ''}`;
    case 'delete': {
      const series = seriesSuffix(state);
      return spec.phase === 'armed'
        ? `Confirmar a exclusão do arquivo de ${state.code} · ${state.title}${series}`
        : `Excluir o arquivo de ${state.code} · ${state.title}${series}`;
    }
    case 'info':
      return `Por que ${state.code} falhou`;
    case 'retry':
      return `Tentar de novo ${state.code}`;
    case 'monitor':
      return state.monitored ? `Parar de monitorar ${state.code}` : `Monitorar ${state.code}`;
    case null:
      return null;
  }
}

function titleFor(
  state: EpisodeActionState,
  slot: EpisodeActionSlotName,
  spec: EpisodeActionSlotConfig,
  label: string | null,
): string | undefined {
  if (isRemovingMarker(state, slot) || spec.action === 'delete')
    return `Excluir o arquivo de ${state.code}${seriesSuffix(state)}`;
  if (spec.action === 'cancel' || spec.action === 'monitor' || spec.action === 'info')
    return label ?? undefined;
  return undefined;
}

function classNameFor(
  state: EpisodeActionState,
  slot: EpisodeActionSlotName,
  spec: EpisodeActionSlotConfig,
): string | null {
  if (isRemovingMarker(state, slot)) return 'tv-series-delete';
  switch (spec.action) {
    case 'download':
      return 'tv-series-download';
    case 'cancel':
      return 'tv-series-cancel';
    case 'delete':
      return 'tv-series-delete';
    case 'monitor':
      return 'tv-series-monitor';
    case 'info':
      return 'tv-series-info-button';
    default:
      return null;
  }
}

function dataFor(
  state: EpisodeActionState,
  slot: EpisodeActionSlotName,
  spec: EpisodeActionSlotConfig,
  ring: EpisodeActionRing,
): Readonly<Record<string, string | undefined>> {
  const subfocusFlag = (action: EpisodeCardAction): string => flag(state.subfocus === action);
  if (isRemovingMarker(state, slot)) {
    return {
      'data-tone': 'danger',
      'data-delete-id': state.key,
      'data-delete-focused': subfocusFlag('delete'),
      'data-delete-armed': 'false',
      'data-delete-busy': 'true',
    };
  }
  switch (spec.action) {
    case 'download':
      return {
        'data-tone': 'default',
        'data-download-id': state.key,
        'data-download-focused': subfocusFlag('download'),
        'data-download-busy': flag(spec.phase === 'pending'),
      };
    case 'cancel': {
      const confirming = state.state === 'cancel-confirming';
      const busy = state.state === 'cancel-pending';
      return {
        'data-tone': confirming || busy ? 'danger' : 'default',
        'data-cancel-id': state.key,
        'data-cancel-confirm': flag(confirming),
        'data-cancel-focused': subfocusFlag('cancel'),
        'data-cancel-busy': flag(busy),
        'data-download-busy': flag(ring.kind === 'spinner'),
        'data-download-progress': ring.kind === 'progress' ? String(ring.percent) : undefined,
      };
    }
    case 'delete': {
      const armed: EpisodeActionSlotPhase = spec.phase;
      return {
        'data-tone': armed === 'armed' ? 'danger' : 'default',
        'data-delete-id': state.key,
        'data-delete-focused': subfocusFlag('delete'),
        'data-delete-armed': flag(armed === 'armed'),
        'data-delete-busy': 'false',
      };
    }
    case 'monitor':
      return {
        'data-tone': state.monitorError ? 'danger' : 'default',
        'data-monitor-id': state.key,
        'data-monitor-value': state.monitored ? 'on' : 'off',
        'data-monitor-focused': subfocusFlag('monitor'),
        'data-monitor-busy': flag(spec.phase === 'pending'),
        'data-monitor-error': state.monitorError ? 'true' : undefined,
      };
    case 'info':
      return {
        'data-tone': 'default',
        'data-info-id': state.key,
        'data-info-focused': subfocusFlag('info'),
      };
    default:
      return {};
  }
}

function ariaBusyFor(
  slot: EpisodeActionSlotName,
  spec: EpisodeActionSlotConfig,
  ring: EpisodeActionRing,
  state: EpisodeActionState,
): 'true' | 'false' | undefined {
  if (isRemovingMarker(state, slot)) return 'true';
  switch (spec.action) {
    case 'download':
    case 'monitor':
      return flag(spec.phase === 'pending');
    case 'cancel':
      return flag(ring.kind === 'spinner');
    default:
      return undefined;
  }
}

function slotSpec(
  state: EpisodeActionState,
  slot: EpisodeActionSlotName,
  spec: EpisodeActionSlotConfig,
): EpisodeActionSlotSpec {
  const ring = ringFor(state, slot, spec);
  const label = labelFor(state, slot, spec, ring);
  return {
    ...spec,
    label,
    title: titleFor(state, slot, spec, label),
    ring,
    data: dataFor(state, slot, spec, ring),
    ariaBusy: ariaBusyFor(slot, spec, ring, state),
    className: classNameFor(state, slot, spec),
  };
}

/**
 * The downloading badge: the proven share when there is evidence, `processando` when there is not.
 * Evidence is the client's sample alone (`statusTag.ts`): the `moving` kind or a known sample
 * share — never the queue percent, which the flattened state keeps for the ring.
 */
function downloadingTag(state: EpisodeActionState): EpisodeStatusTag {
  const percent = state.transferPercent === undefined ? state.percent : state.transferPercent;
  const hasEvidence = state.transferKind === 'moving' || (percent !== null && percent > 0);
  if (!hasEvidence) return { text: 'processando', tone: 'progress' };
  return {
    text: percent === null ? 'baixando' : `baixando ${percent}%`,
    tone: 'progress',
  };
}

function soonTag(state: EpisodeActionState): EpisodeStatusTag {
  return state.monitored
    ? { text: 'aguardando lançamento', tone: 'soon' }
    : { text: 'pronto para agendar', tone: 'soon' };
}

/** A `watch-pending` row wears its origin's badge; without an origin it carries the table's `null`. */
function inheritedTag(state: EpisodeActionState): EpisodeStatusTag | null {
  switch (state.origin) {
    case 'downloading':
      return downloadingTag(state);
    case 'preparing':
      return { text: 'processando', tone: 'progress' };
    case 'downloaded':
    case 'unanswered':
      return { text: 'baixado', tone: 'success' };
    case 'upcoming':
      return soonTag(state);
    case 'failed':
      return { text: 'falhou', tone: 'danger' };
    case 'removing':
      return { text: 'removendo', tone: 'danger' };
    case 'missing':
    case 'unavailable':
      return { text: 'pronto para baixar', tone: 'neutral' };
    default:
      return null;
  }
}

function tagFor(state: EpisodeActionState): EpisodeStatusTag | null {
  if (state.state === 'upcoming' || state.state === 'monitor-pending') return soonTag(state);
  if (state.state === 'downloading') return downloadingTag(state);
  if (state.state === 'watch-pending') return inheritedTag(state);
  return STATE_ACTION_CONFIG[state.state].tag;
}

function orbFor(state: EpisodeActionState): string {
  if (state.state === 'watch-pending') {
    switch (state.origin) {
      case 'upcoming':
        return 'soon';
      case 'failed':
        return 'retry';
      case 'preparing':
      case 'downloading':
        return 'download';
      case 'downloaded':
      case 'unanswered':
        return 'play';
      default:
        break;
    }
  }
  return STATE_ACTION_CONFIG[state.state].orb;
}

export class EpisodeActionService {
  /** The last refused press, kept at this border so the screen can show why nothing happened. */
  lastError: InvalidTransitionError | null = null;

  getCardConfig(state: EpisodeActionState): EpisodeCardActionConfig {
    const entry = STATE_ACTION_CONFIG[state.state];
    return {
      primary: slotSpec(state, 'primary', entry.primary),
      secondary: slotSpec(state, 'secondary', entry.secondary),
      tag: tagFor(state),
      orb: orbFor(state),
    };
  }

  /**
   * Validates the press before delegating: a refused transition returns `{ ok: false, error }`
   * without touching any handler; a valid one calls its handler exactly once. A valid press whose
   * handler the screen has not wired yet is a successful no-op — validation passed, there is
   * simply nobody to call.
   */
  press(
    slot: EpisodeActionSlotName,
    state: EpisodeActionState,
    handlers: EpisodeCardHandlers,
  ): EpisodePressResult {
    let decision;
    try {
      decision = evaluate(state, slot);
    } catch (error) {
      if (error instanceof InvalidTransitionError) {
        this.lastError = error;
        return { ok: false, error };
      }
      throw error;
    }
    const handler = handlers[decision.action];
    if (handler !== undefined) handler();
    this.lastError = null;
    return { ok: true };
  }
}

/** The shared facade instance the screens paint from. */
export const episodeActionService = new EpisodeActionService();
