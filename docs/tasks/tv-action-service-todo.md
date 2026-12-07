# TODO — TV action service (branch develop)

Plano: `docs/tasks/tv-action-service-plan.md`

- [x] **T1 — Núcleo do serviço (puro)**
  - `service/state.ts`: `EpisodeActionState` (15 estados achatados + dados) e `deriveActionState({card, focus, key, code, title, seriesTitle})`.
  - `still/double-button/stateActionConfig.ts`: `STATE_ACTION_CONFIG` Record exaustivo state → {primary, secondary (action/mode/phase), tag, orb}.
  - `service/evaluator.ts`: `evaluate(state, slot)` → decisão; inválido lança `InvalidTransitionError`.
  - `service/facade.ts`: `EpisodeActionService.getCardConfig(state)` (interpola label/ring/ícone) e `press(slot, state, handlers)` (valida antes, erro na borda, delega handler).
  - Testes novos: derivação por estado/focus, config exaustiva, evaluator (válido×inválido com erro tipado), press inválido não chama handler.
  - Prova: testes novos + `EpisodeCard.test.tsx` + `statusTag.test.ts` verdes (183 testes).
  - Status: done

- [x] **T2 — DoubleButton na UI**
  - `still/double-button/DoubleButton.tsx` renderiza primary+secondary a partir da fachada; `StillCard` usa no lugar de `EpisodeMediaAction`.
  - DOM/`data-*`/aria-labels idênticos aos atuais (sem mudar testes).
  - Prova: `EpisodeCard.test.tsx` verde sem alteração (focados: 193 testes; typecheck e `pnpm quality` verdes).
  - Status: done

- [x] **T3 — Review + gate + push develop**
  - Review read-only por tarefa; gate do gestor (testes focados + quality).
  - Push incremental na `develop` ao fim de T1 e T2.
  - Status: done (T1 pushado; T2 pushado ao fim desta tarefa)

## Regra de branch (definida pelo usuário)
- Toda branch de trabalho nasce da `develop`.
- Push contínuo para a `develop` (local + remote) ao fim de cada tarefa; nunca push direto na `main`.
