import type { ReactElement } from 'react';
import { ActionButton, type ActionButtonProps } from './ActionButton';

/**
 * A 2-step confirmation button (layers 3/4): `idle` renders the normal face, `armed` renders the
 * "are you sure?" face (danger/red, no spinner), `pending` renders the in-flight face (translucent
 * with a danger spinner). The caller owns the phase and the per-phase config; this component only
 * selects the right face — no timers, no state, no decisions.
 */

export type ConfirmPhase = 'idle' | 'armed' | 'pending';

export interface ConfirmActionButtonProps {
  phase: ConfirmPhase;
  idle: ActionButtonProps;
  armed: ActionButtonProps;
  pending: ActionButtonProps;
}

export function ConfirmActionButton({
  phase,
  idle,
  armed,
  pending,
}: ConfirmActionButtonProps): ReactElement {
  const props = phase === 'pending' ? pending : phase === 'armed' ? armed : idle;
  return <ActionButton {...props} />;
}

/** Danger preset name (layer 4) — same 2-step shape, used for destructive confirms. */
export const DangerDoubleCheckButton = ConfirmActionButton;
