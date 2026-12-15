# Action strategies plan

## Goal
Move TV episode user actions out of ad-hoc hook orchestration into user-intent actions built by factories with injected system actions. Components emit intent; facade validates/dispatches; system actions execute side effects.

## Contract
- System action: injected async function (adapter), no UI knowledge.
- User-intent action: factory-built object `{ id, run(ctx, deps) }`.
- `run` is an `AsyncGenerator<ActionEvent, ActionResult, void>`.
- `ActionEvent`: `confirming | pending | running(progress?) | error`.
- `ActionResult`: `success | cancelled | error`.
- `ctx` carries `signal: AbortSignal` + action payload.

## Slices
- [ ] S1: add action contract types (`ActionEvent`, `ActionResult`, `ActionContext`, system action ports, intent action shape) + unit tests.
- [ ] S2: add 9 intent factories (watch/retry/download/cancel-download/delete-file/monitor/unmonitor/undo-removal/show-reason) composed from injected deps + tests for yielded events/order.
- [ ] S3: add runner/registry in service facade; facade builds registry from deps and executes generator, reducing events to emitted state; tests.
- [ ] S4: wire TV screen hooks to provide system-action adapters and consume facade execution (replace direct API orchestration paths where possible) + update tests.
- [ ] S5: run focused tests, typecheck, full gate; record proof.

## Proof per slice
- S1-S3: vitest unit tests green (fail before / pass after).
- S4: existing TV tests updated/green + new integration-level tests for dispatch.
- S5: `node scripts/gate.sh` PASS.

## Notes
- Keep state derivation (`deriveActionState`/`STATE_ACTION_CONFIG`) as source of truth for UI.
- Do not put React imports in service layer.
- Preserve cancel/delete parity and pending-blocking behavior.