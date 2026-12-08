# TODO

- [done] S1: action contract types (events/result/context/ports/intent shape) + unit tests
- [done] S2: 9 intent factories composed from injected system deps + tests
- [done] S3: facade registry + generator runner/dispatch + tests
- [done] S4: migração para intents/estratégias
- [done] S5: focused tests, typecheck, `node scripts/gate.sh` PASS
- [dropped] S6: TV player-prep tag e borda preenchida — revertido a pedido (`5b35e2f`)

## S7 — Higienização dos fluxos de play (em andamento)

Plano externalizado antes de tocar em código. Três frentes independentes, uma worktree e um executor por frente; reviewer separado e read-only por frente; gestor mede por fora e integra por cherry-pick (sem merge).

### Frente 01 — API/front rules (`hygiene/api-rules`)
- [pending] S7.1.1: unificar estados vivos e nomes (`ACTIVE_QUEUE_STATES` vs `DOWNLOAD_IN_FLIGHT_STATES` vs `LIVE_DOWNLOAD_STATES`) — prova: teste com `importing` falha antes, passa depois
- [pending] S7.1.2: centralizar regra `playable` preservando `imported`-sem-arquivo — prova: teste com answer obsoleto falha antes, passa depois
- [pending] S7.1.3: unificar normalização de hash e derivação de `phase`; remover `phaseOfState` — prova: teste com hash maiúsculo/SPACE falha antes, passa depois
- [pending] S7.1.4: corrigir comentário de `watch.service.ts` e contratos DTO/doc — prova: diff revisado pelo reviewer
- [pending] S7.1.5: gate + commit + review por item de aceite

### Frente 02 — action rules (`hygiene/action-rules`)
- [pending] S7.2.1: uma fonte de permissão para play/cancel entre avaliador, `actionsFor` e tabela — prova: teste de `missing`/`downloading` falha antes, passa depois
- [pending] S7.2.2: constante única de `Preparando o player…` e helper de `queuing||waiting` — prova: teste de literal/helper falha antes, passa depois
- [pending] S7.2.3: corrigir `docs/contracts.md:992` e remover `tvNavigation.ts` morto — prova: grep sem chamadas + diff revisado
- [pending] S7.2.4: gate + commit + review por item de aceite (com print da tela afetada)

### Frente 03 — play async (`hygiene/play-async`)
- [pending] S7.3.1: testar corrida cancel/remover vs. continuação do play (ANTES/DURANTE/DEPOIS) — prova: teste falha antes, passa depois
- [pending] S7.3.2: testes diretos de `useStartWatch`/`useWatchWait` (segundo begin, stop/unmount, ready sem target, falha do poll, silêncio) — prova: testes novos vermelhos antes do fix
- [pending] S7.3.3: padronizar `pending` de erro do watch com `detail` — prova: teste falha antes, passa depois
- [pending] S7.3.4: remover dispatch ocioso e AbortController nunca abortado — prova: grep sem chamadas em produção + gate
- [pending] S7.3.5: cobrir ramos de erro de `/tv/play` e refetch durante waiting — prova: testes novos
- [pending] S7.3.6: gate + commit + review por item de aceite (com print da tela afetada)

### Integração (gestor)
- [pending] S7.4.1: conferir por script os 3 specs × itens de aceite (prova por item); faltou um → FAIL nomeado
- [pending] S7.4.2: cherry-pick das 3 branches em `develop`, resolver conflitos sem merge commit
- [pending] S7.4.3: gate final do gestor + rebuild/restart anime2 + verificação Playwright
- [pending] S7.4.4: push de `develop` e acompanhar CI; remover worktrees temporárias
