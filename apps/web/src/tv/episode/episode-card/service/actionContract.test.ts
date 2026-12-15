import { describe, expect, it, vi } from 'vitest';
import { runAction } from './actionRunner';
import type { ActionContext, ActionEvent, UserIntentAction } from './actionContract';

const ctx = (signal?: AbortSignal): ActionContext => ({
  signal: signal ?? new AbortController().signal,
});

describe('action runner (generator contract)', () => {
  it('collects yielded events in order and returns the final result', async () => {
    const action: UserIntentAction<{ work: () => Promise<{ done: true }> }, { done: true }> = {
      id: 'demo',
      async *run(_ctx, deps) {
        yield { status: 'pending' };
        yield { status: 'running', progress: 0.5 };
        const out = await deps.work();
        return { status: 'success', data: out };
      },
    };

    const seen: ActionEvent[] = [];
    const result = await runAction(
      action,
      ctx(),
      { work: async () => ({ done: true as const }) },
      (event) => {
        seen.push(event);
      },
    );

    expect(seen).toEqual([{ status: 'pending' }, { status: 'running', progress: 0.5 }]);
    expect(result).toEqual({ status: 'success', data: { done: true } });
  });

  it('turns a thrown error into an error result and emits error event', async () => {
    const boom = new Error('boom');
    const action: UserIntentAction<Record<string, never>, never> = {
      id: 'boom',
      async *run() {
        yield { status: 'pending' };
        throw boom;
      },
    };

    const seen: ActionEvent[] = [];
    const result = await runAction(action, ctx(), {}, (event) => {
      seen.push(event);
    });

    expect(seen).toEqual([{ status: 'pending' }, { status: 'error', error: boom }]);
    expect(result).toEqual({ status: 'error', error: boom });
  });

  it('returns cancelled when signal is already aborted before start', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const run = vi.fn(async function* () {
      yield { status: 'pending' as const };
      return { status: 'success' as const };
    });
    const action: UserIntentAction<Record<string, never>, void> = { id: 'x', run };

    const result = await runAction(action, ctx(ctrl.signal), {});

    expect(result).toEqual({ status: 'cancelled' });
    expect(run).not.toHaveBeenCalled();
  });
});
