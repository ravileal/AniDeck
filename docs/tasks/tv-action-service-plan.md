# TV episode action service — plano

## Decisões fechadas (conversa)
- **Um estado só**, achatado (sem eixo kind×phase): `EpisodeActionState` = discriminante único { upcoming, unavailable, missing, download-pending, preparing, downloading, cancel-confirming, cancel-pending, downloaded, unanswered, delete-armed, failed, removing, monitor-pending, watch-pending } + dados (key, code, title, seriesTitle, percent, transferKind, playable, cancelable, monitored, reason).
- **Card duplo**: todo estado tem `primary` + `secondary`; config libera ou não cada slot. Exceção: `unavailable` sem botões (por enquanto).
  - `primary` = play (ou retry em `failed`); modos: liberado / bloqueado / visual / pending.
  - `secondary` = download/cancel/delete/monitor/info/remoção; fases idle/armed/pending.
- **Tabela fixa** `STATE_ACTION_CONFIG`: Record exaustivo estado → { primary{action,mode,phase}, secondary{action,mode,phase}, tag, orb }. Mora em `still/double-button/stateActionConfig.ts` (dado puro, sem React).
- **Evaluator**: `evaluate(state, slot)` valida a transição desejada; inválida (slot não liberado/bloqueado/visual/ausente, ou fase pending) → lança `InvalidTransitionError {state, slot, reason}`. Válida → decisão `arm | execute`.
- **Fachada** `EpisodeActionService`: único contato dos componentes. `deriveState(cardState, focus, display)` monta o estado único; `getCardConfig(state)` lê a tabela + interpola dados (label/ring/ícone); `press(slot, state, handlers)` = evaluator → (captura erro na borda, sem API) → delega ao handler da tela. API só nos handlers/sub-serviço da tela — **componente nunca chama API nem decide regra**.
- Componentes (`StillCard`, `DoubleButton`, `ActionButton`) só pintam o spec dos 2 slots.

## Escopo das tarefas
- **T1 — Núcleo do serviço** (puro, sem UI): tipos do estado único + `deriveActionState`, tabela `STATE_ACTION_CONFIG`, evaluator + erro tipado, fachada (`getCardConfig`/`press`), testes de unidade (matriz estado×slot, inválido lança e não chama handler). Prova: testes novos verdes + focados existentes verdes.
- **T2 — DoubleButton na UI**: `DoubleButton` (2 slots sempre) consumindo a fachada no lugar de `EpisodeMediaAction`/`corners` no `StillCard`; DOM/`data-*`/labels idênticos. Prova: `EpisodeCard.test.tsx` verde sem mudar testes.
- **T3 — Gate/review/push develop**: revisores por tarefa, gate do gestor, push contínuo na `develop`.

## Fronteiras mantidas
- Máquina de confirmação de 2 cliques segue nos hooks da tela (`useRowSubfocus`, `useRowDeleteArm`); a fachada valida **antes** de delegar a ela.
- `actionsFor` continua existindo; a tabela nova é a fonte dos slots na UI do still. Divergência é bug coberto por teste cruzado em T1.
- Análise visual (prints) fora do escopo: refactor sem mudança visual pretendida, coberto pelos testes de DOM existentes.
