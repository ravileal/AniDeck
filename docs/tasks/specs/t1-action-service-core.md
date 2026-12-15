Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# T1 — Núcleo do EpisodeActionService (puro, sem UI)

Trabalhe no worktree `/home/ravi/projects/.worktrees/anime-tracker-tv-action-service` (branch `develop`). Não mude de branch. Não faça push (o gestor empurra).

## Leia antes
- `docs/tasks/tv-action-service-plan.md` (decisões fechadas — siga-as)
- `apps/web/src/tv/episode/actions.ts` (tabela de permissão atual)
- `apps/web/src/tv/episode/state.ts` (EpisodeCardState)
- `apps/web/src/tv/episode/display.ts` e `statusTag.ts` (vocabulário de tag: removendo > cancelando > falhou > baixando/processando > upcoming > baixado > pronto para baixar)
- `apps/web/src/tv/episode/episode-card/types.ts` (EpisodeCardFocus/Handlers)
- `apps/web/src/tv/episode/episode-card/still/corners.tsx` e `buttons.tsx` (comportamento atual a preservar nos specs)
- `apps/web/src/tv/episode/episode-card/still/info.tsx` (`cancelRingOf`)

## Entregáveis (paths)
- `apps/web/src/tv/episode/episode-card/service/state.ts` — tipo plano + derivação
- `apps/web/src/tv/episode/episode-card/service/evaluator.ts` — evaluator + `InvalidTransitionError`
- `apps/web/src/tv/episode/episode-card/service/facade.ts` — `EpisodeActionService`
- `apps/web/src/tv/episode/episode-card/still/double-button/stateActionConfig.ts` — tabela fixa
- Testes: `.../service/*.test.ts` (novos)
- `docs/tasks/tv-action-service-todo.md` — marcar T1

## Contrato
1. `EpisodeActionState` = um objeto achatado: `{ state: <15 literais>, key, code, title, seriesTitle?, percent, transferKind?, playable, cancelable, monitored, reason? }`. Os 15: upcoming, unavailable, missing, download-pending, preparing, downloading, cancel-confirming, cancel-pending, downloaded, unanswered, delete-armed, failed, removing, monitor-pending, watch-pending.
2. `deriveActionState({card, focus, key, code, title, seriesTitle})`: mapeia EpisodeCardState+EpisodeCardFocus para o estado único. Regras: removing→removing; failed→failed; pendingAction=watch→watch-pending; focus.confirming→cancel-confirming; pending cancel→cancel-pending; pending download→download-pending; pending monitor→monitor-pending; armed delete→delete-armed; senão o kind direto. Dados: percent/transfer/playable/cancelable/monitored/reason conforme o kind.
3. `STATE_ACTION_CONFIG: Record<state, {primary:{action,mode,phase}, secondary:{action,mode,phase}, tag:{text,tone}|null, orb:string}>`, congelado. Modos: 'liberado'|'bloqueado'|'visual'|'ausente'. Conforme o plano:
   - upcoming: P play/visual, S monitor/liberado/idle
   - unavailable: P ausente, S ausente
   - missing: P play/liberado, S download/liberado/idle
   - download-pending: P play/liberado, S download/liberado/pending
   - preparing: P play/liberado, S cancel/liberado/idle
   - downloading: P play/liberado, S cancel/liberado/idle
   - cancel-confirming: P play/bloqueado, S cancel/liberado/armed
   - cancel-pending: P play/bloqueado, S cancel/liberado/pending
   - downloaded/unanswered: P play/liberado, S delete/liberado/idle
   - delete-armed: P play/liberado, S delete/liberado/armed
   - failed: P retry/liberado, S info/liberado/idle
   - removing: P play/bloqueado, S action=null/liberado/pending (marcador de remoção; mode liberado mas não interativo — represente com phase 'pending' e documente; se preferir mode próprio, justifique no código)
   - monitor-pending: P play/bloqueado, S monitor/liberado/pending
   - watch-pending: P play/liberado/pending, S: action=null/mode 'visual'/phase 'idle' (herda origem; documente)
   Tags (text/tone) devem bater com o vocabulário atual: removendo/cancelando danger; falhou danger; baixando progress; processando progress (preparing/download-pending); baixado (downloaded/unanswered/delete-armed); pronto para baixar (missing). upcoming/unavailable/monitor-pending/watch-pending: null ou o texto atual — confira em display.ts/statusTag.ts e siga.
4. `evaluate(state, slot)`: lê a config; slot liberado e phase != 'pending' → válido (retorna {kind:'execute', action} ou {kind:'arm', action} quando phase idle e action de 2 passos cancel/delete); qualquer outro caso lança `InvalidTransitionError` (classe com campos state/slot/reason). Slot 'removing' secondary nunca é válido.
5. `EpisodeActionService`:
   - `getCardConfig(state)` → { primary: SlotSpec, secondary: SlotSpec, tag, orb } onde SlotSpec tem action/mode/phase + label interpolado (code/title/seriesTitle), ring derivado (cancel: busy→spinner, confirming→sem ring, preparing/sem amostra→spinner, senão progress com percent; download: pending→spinner; monitor: pending→spinner; delete armed→sem ring) e data-* equivalentes aos atuais de corners.tsx.
   - `press(slot, state, handlers)`: chama evaluator; se lançar, captura, guarda `lastError` e retorna `{ok:false, error}` SEM chamar handler; se válido, chama `handlers[action]` uma vez e retorna `{ok:true}`.
6. Testes novos cobrindo: derivação (cada regra), exaustividade da config (15 chaves), evaluator válido/inválido por estado×slot (inválido lança com campos), press inválido não chama handler, press válido chama handler 1× com a ação certa, specs de label/ring principais (cancel armed sem ring, cancel pending com spinner, delete armed).
7. Não tocar UI (StillCard/corners/buttons), não tocar testes existentes, não mudar actionsFor.

## Prova
`pnpm -s exec nx test web --skip-nx-cache -- --run src/tv/episode/episode-card/service src/tv/episode/EpisodeCard.test.tsx src/tv/episode/statusTag.test.ts` verde. Commit com paths explícitos (nunca git add -A), mensagem convencional. Reporte status/arquivos/testes/commit/preocupações.
