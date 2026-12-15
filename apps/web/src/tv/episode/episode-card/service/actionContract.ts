/**
 * Contract for user-intent actions executed by the facade.
 *
 * A user-intent action is built by a factory with injected system-action deps.
 * It does not know concrete implementations (HTTP, player, DB); it only calls deps.
 * Execution is an async generator so progress can be yielded continuously.
 */

export type ActionEvent =
  | { status: 'confirming' }
  | { status: 'pending' }
  | { status: 'running'; progress?: number }
  | { status: 'error'; error: unknown };

export type ActionResult<T = void> =
  { status: 'success'; data?: T } | { status: 'cancelled' } | { status: 'error'; error: unknown };

export interface ActionContext {
  signal: AbortSignal;
}

export interface UserIntentAction<TDeps, TResult = void, TPayload = void> {
  id: string;
  run(
    ctx: ActionContext,
    deps: TDeps,
    payload: TPayload,
  ): AsyncGenerator<ActionEvent, ActionResult<TResult>, void>;
}

export type AnyUserIntentAction = UserIntentAction<unknown, unknown, unknown>;

export type ActionDepsOf<TAction> =
  TAction extends UserIntentAction<infer TDeps, unknown, unknown> ? TDeps : never;
