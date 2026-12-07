import type { ActionContext, ActionEvent, ActionResult, UserIntentAction } from './actionContract';

async function cancelIterator<TResult>(
  iterator: AsyncGenerator<ActionEvent, ActionResult<TResult>, void>,
): Promise<ActionResult<TResult>> {
  if (typeof iterator.return !== 'function') return { status: 'cancelled' };
  try {
    await iterator.return({ status: 'cancelled' });
  } catch {
    // ignore generator return errors on cancellation
  }
  return { status: 'cancelled' };
}

/**
 * Runs a user-intent action generator, forwarding yielded events.
 * Thrown errors become an error event + error result (contract-safe for UI).
 */
export async function runAction<TDeps, TResult, TPayload>(
  action: UserIntentAction<TDeps, TResult, TPayload>,
  ctx: ActionContext,
  deps: TDeps,
  onEvent?: (event: ActionEvent) => void,
  payload?: TPayload,
): Promise<ActionResult<TResult>> {
  if (ctx.signal.aborted) return { status: 'cancelled' };

  try {
    const iterator = action.run(ctx, deps, payload as TPayload);
    while (true) {
      if (ctx.signal.aborted) return await cancelIterator(iterator);
      const next = await iterator.next();
      if (next.done) return next.value;
      onEvent?.(next.value);
    }
  } catch (error) {
    const event: ActionEvent = { status: 'error', error };
    onEvent?.(event);
    return { status: 'error', error };
  }
}
