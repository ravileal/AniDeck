import type { TransferKind } from '../../../../api/transfer';
import type { EpisodeCardAction } from '../../actions';
import type {
  EpisodeActionSlotConfig,
  EpisodeActionSlotMode,
  EpisodeActionSlotPhase,
} from '../media-item/double-button/stateActionConfig';
import type { EpisodeActionSlotName } from './evaluator';
import type { EpisodeActionState } from './state';

/**
 * One slot of the double-button card, as paintable data: the table entry (`action`/`mode`/`phase`)
 * plus everything the corners interpolate from the episode itself — the spoken label, the ring the
 * corner wears (the derivation `cancelRingOf` already made in the still), and the `data-*`
 * markers the stylesheet and the specs read. Pure builders; the facade assembles them.
 */

export type EpisodeActionRing =
  | { kind: 'none' }
  | { kind: 'spinner'; className: string }
  | { kind: 'progress'; percent: number; className: string };

export interface EpisodeActionSlotSpec extends EpisodeActionSlotConfig {
  /**
   * Button-level blocking, derived from the effective mode: every mode but `liberado` paints the
   * button disabled (`bloqueado`/`visual`/`ausente`), and so does the removal marker, whose mode
   * stays `liberado` only because it paints as a live-looking corner. A `liberado` slot in phase
   * `pending` is not blocked — it stays visually enabled and the press is refused by the evaluator.
   */
  blocked: boolean;
  /** The accessible name, interpolated from code/title/series; `null` where the slot has no verb. */
  label: string | null;
  title?: string;
  ring: EpisodeActionRing;
  data: Readonly<Record<string, string | undefined>>;
  ariaBusy?: 'true' | 'false';
  /** The corner's own class where one exists today; the orb owns `play`/`retry`, so they carry none. */
  className: string | null;
}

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

/** The play label: the player being prepared, the live download, or the plain open. */
function playLabel(state: EpisodeActionState): string {
  if (state.state === 'watch-pending') return 'Preparando o player…';
  return state.transferKind === 'moving' && state.percent !== null
    ? `Assistir enquanto baixa ${state.title} · ${state.percent}%`
    : `Assistir ${state.title}`;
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
      return playLabel(state);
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

/**
 * The cancel the episode data refuses paints nothing — `ausente`, not a painted corner: before the
 * facade, `actionsFor` never drew a cancel corner on a locked downloading row (still importing), and
 * the evaluator's data gate (`evaluator.ts`) keeps refusing its press. The spec is where the still
 * reads that from, so no component re-derives it.
 */
function cancelGateMode(
  state: EpisodeActionState,
  spec: EpisodeActionSlotConfig,
): EpisodeActionSlotMode | undefined {
  const gatedState =
    state.state === 'downloading' ||
    state.state === 'cancel-confirming' ||
    state.state === 'cancel-pending';
  return spec.action === 'cancel' && gatedState && state.cancelable !== true
    ? 'ausente'
    : undefined;
}

/** Button-level blocking of a slot: any effective mode but `liberado`, plus the removal marker. */
function blockedFor(
  state: EpisodeActionState,
  slot: EpisodeActionSlotName,
  mode: EpisodeActionSlotMode,
): boolean {
  return mode !== 'liberado' || isRemovingMarker(state, slot);
}

/** Builds the paintable spec of one slot from its table entry and the episode's data. */
export function slotSpecFor(
  state: EpisodeActionState,
  slot: EpisodeActionSlotName,
  spec: EpisodeActionSlotConfig,
): EpisodeActionSlotSpec {
  const ring = ringFor(state, slot, spec);
  const label = labelFor(state, slot, spec, ring);
  const mode = cancelGateMode(state, spec) ?? spec.mode;
  return {
    ...spec,
    mode,
    blocked: blockedFor(state, slot, mode),
    label,
    title: titleFor(state, slot, spec, label),
    ring,
    data: dataFor(state, slot, spec, ring),
    ariaBusy: ariaBusyFor(slot, spec, ring, state),
    className: classNameFor(state, slot, spec),
  };
}
