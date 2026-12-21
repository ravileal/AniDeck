Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de comecar.

# OQG — Review round 1 (FAIL) — findings a corrigir

Branch `fix/download-queued-outbox` (`c7bdcce6` + `99dcc866`). Corrigir I-1, I-2 e M-1..M-3 antes do re-review.

## Important

1. **I-1 — corrida cancel × ack ressuscita `cancelled` e publica `episode.grabbed` (`apps/api/src/queue/outbox.delivery.ts:83-108`):**
   `acknowledge` commita a linha como `published`; se cancel entrar entre ack e `publishGrabbed`, `publishGrabbedBestEffort` ainda publica `episode.grabbed` e `queue.transition(... 'published')` reescreve linha cancelada (`queue-items.write.ts:98-121`). Corrigir: reler linha antes de publicar `episode.grabbed` e transição de auditoria condicional (somente se state ainda `published`), abandonar fluxo se `cancelled`/ausente; adicionar teste da corrida cancel durante publish.

2. **I-2 — retry não atômico `failed→queued` + rearme do outbox (`apps/api/src/queue/queue.lifecycle.ts:57-78`, `outbox.service.ts:188-199`):**
   transição e rearme em transações separadas; crash/erro deixa linha `queued` com `last_error=null` e outbox `failed`/ausente, e o reconcile legado só pega `last_error='hub_unavailable'`. Corrigir: unir `failed→queued` + rearm numa transação do repositório (ou equivalente atômico) E fazer o reconcile de boot cobrir qualquer linha `queued` sem outbox `pending|delivered|cancelled` (recriar pending ou failed nomeado), com testes de crash/erro e retry com hub ainda fora.

## Minor

- **M-1:** `AGENTS.md` exige atualizar `README.md` e `AGENTS.md` quando o comportamento muda; README/AGENTS ainda resumem retry sem outbox. Atualizar docs (tabela/failure modes) sem tocar em regras globais.
- **M-2:** `apps/api/src/app.module.ts` e specs `series.service.spec.ts`/`download-all.service.spec.ts` fora da lista literal de owner paths; registrar no spec/TODO como wiring/harness aceitos (sem mudanca de escopo).
- **M-3:** adicionar testes da corrida cancel durante publish (I-1) e de retry com hub ainda fora → outbox `pending`/`origin=retry` → entrega automática depois.

## Re-aceite

- RED→GREEN para I-1/I-2 e coberturas novas; `nx test api`, `node scripts/gate.sh`, `node scripts/contract-drift.mjs --strict`, `quality`; baseline justificado; atualizar TODO/spec com numeros reais e commitar paths explicitos. Sem merge/push/deploy, sem producao/Docker real.

## Resolucao (medida em 19/12/2026)

- **I-1:** `queue-items.write.ts` ganhou `transitionFrom` (CAS por `state` esperado); `outbox.delivery.ts:publishGrabbed` relê a linha antes de `episode.grabbed` e só aplica a transição de auditoria se ainda estiver `published`; se `cancelled`/ausente, abandona. Testes: cancel depois do ack (sem `episode.grabbed`, sem transição extra) e cancel durante `episode.grabbed` (linha continua `cancelled`).
- **I-2:** `queue-outbox.store.ts:rearmRetry` faz `failed→queued` (attempts+1, clears `last_error`) + rearm/criação do outbox na MESMA transação SQLite (compartilha `armPending` com `rearm`); `outbox.service.ts:rearmAndAttempt` usa `rearmRetry`; `queue.lifecycle.ts:retry` constrói o payload a partir da linha `failed` e responde 409 `not_failed` se a linha mudou. Boot reconcile passou a listar qualquer `queued` sem outbox ativo (`pending|delivered|cancelled`) — inclusive outbox `failed` rearmado no lugar e linhas sem outbox de crash. Testes: falha injetada no UPDATE e no INSERT do outbox (rollback total, linha segue `failed`/`attempts` original, zero publish), reconcile de outbox `failed`, linha sem outbox e irrecuperável, e retry com hub fora → `pending/origin=retry` → entrega automática com a mesma chave.
- **M-1:** `README.md`, `AGENTS.md`, `docs/architecture.md`, `docs/contracts.md` e `docs/runbook.md` atualizados (outbox durável, retry atômico, cancel pós-ack, reconcile de qualquer `queued` sem outbox ativo).
- **M-2:** owner paths de wiring/harness aceitos registrados em `spec/59-download-queued-outbox.md` (`app.module.ts`/`queue.providers.ts`, specs/fakes de queue/series/downloads/config e helpers).
- **M-3:** coberturas novas em `outbox-integration.spec.ts` (6 casos da rodada).
- **Medicoes:** RED `outbox-integration.spec.ts -t "review round 1"` 5 falhas | 1 passe (6 testes); GREEN 6/6. Foco outbox/reconcile (4 arquivos) 44/44. `nx test api` 177 passed | 1 skipped arquivos, 2128 passed | 1 skipped testes. `node scripts/gate.sh` → `GATE: PASS` (8/10; player-contract e visual skipped por ambiente). `node scripts/contract-drift.mjs --strict` 0 new / 4 known (exit 0). `quality` PASS apos `--update --force` restrito aos arquivos do diff. `format:check` verde. Disco `/home` 14.7M KiB livres antes → 12.6M KiB depois (piso 11.01M).
