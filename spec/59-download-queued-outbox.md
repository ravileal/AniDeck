Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de comecar.

# 59 — Outbox duravel para `download.queued` no AniDeck

## Contexto e evidencia

Incidente de 18–19/12/2026 (`media-stack-60f0fdac`): o 2o pedido (`40bed6fe`) falhou ao publicar
`download.queued` no hub; `EventPublisher` tentou um retry imediato e retornou `eventId:null`.
`GrabService` gravou a linha local `queued` com `last_error=hub_unavailable` e nunca republicou
(nao existe outbox; `POST /queue/:id/retry` so sai de `failed`). O hub/Transmission nunca
recebeu esse pedido. No caminho feliz o hub deduplica por `X-Idempotency` (`download_id`), o
executor e idempotente por infohash e por `queue_gate`; portanto replay da mesma chave e seguro,
mas hoje o evento se perde quando o hub esta fora.

## Contrato

### 1. Outbox duravel dedicado a `download.queued`

- Migracao aditiva nova em `apps/api/src/db/migrations/` (com `down()`; nunca editar migracao
  antiga) criando `queue_outbox`:
  - `id` PK, `queue_item_id` FK -> `queue_items(id) ON DELETE CASCADE`,
    `topic='download.queued'`, `idempotency_key` unico (= `queue_item_id`/download_id),
    `payload` JSON congelado (schema atual de `download.queued`), `state`
    `pending|delivered|failed|cancelled`, `origin` `grab|retry`,
    `attempts`, `last_status`, `last_error`, `next_attempt_at`, `hub_event_id`,
    `created_at`, `updated_at`, `delivered_at`; indices por `(state, next_attempt_at)` e
    `queue_item_id`.
- **Enqueue atomico:** ao criar a linha `queue_items` do grab, inserir tambem a linha
  `queue_outbox` `pending` na MESMA transacao SQLite (uuid da fila gerado antes/dentro); nao
  pode existir linha `queued` nova sem outbox. Linhas legadas `queued` com
  `last_error=hub_unavailable` sem outbox sao reconciliadas no boot: criam `pending` com payload
  reconstruido da linha; se irrecuperavel, viram `failed` com `last_error=hub_unavailable`
  (retry manual visivel) — nunca somem nem ficam presas para sempre.
- **Fast path:** depois do commit, tenta publicar imediatamente. Sucesso (HTTP 200/202 com
  `eventId` numerico, inclusive `duplicado:true`) => outbox `delivered`, `hub_event_id`
  gravado, `delivered_at`, e efeitos normais do fluxo (`grab`: `queued→published` + audit +
  `episode.grabbed` best-effort com a mesma chave; `retry`: audit `queued→queued`). Falha =>
  outbox permanece `pending`, incrementa `attempts`, grava `last_status/last_error` e
  `next_attempt_at`, linha continua `queued` com `last_error=hub_unavailable` (contrato/UI
  atuais de erro preservados). Resposta 202 ao usuario continua; o pedido nao se perde.

### 2. Retry automatico duravel

- Novo `OutboxService` no backend (Nest, mesmo modulo/providers da fila): no boot
  (`OnApplicationBootstrap`) drena `pending` vencidos/implantados; agenda um unico `setTimeout`
  para o menor `next_attempt_at` (sem `setInterval`, `unref`, limpa no `OnModuleDestroy`),
  acorda tambem em enqueue/retry/cancel mas nunca concorrente para o mesmo item
  (single-flight). Nao depende de request do usuario, cron de host nem daemon externo.
- Backoff exponencial persistido, com defaults e knobs de config/env testaveis
  (`OUTBOX_RETRY_BASE_MS` default 5000, `OUTBOX_RETRY_MAX_MS` default 3600000,
  `OUTBOX_MAX_ATTEMPTS` default 20; validados, invalido falha nomeado). `next_attempt_at` e
  fonte de verdade (restart nao perde/repete atraso). Erro de rede/timeout/5xx/408/429 =>
  retryable; 4xx de contrato => `failed` direto.
- **Ack/chave/idempotencia:** payload e `X-Idempotency` continuam os do `download.queued`
  atual (`idempotency_key=queue_item_id`). Ack perdido/crash apos hub aceitar: outbox fica
  `pending` ou e reenviado com a MESMA chave; hub responde 200 duplicado com mesmo `eventId`;
  nada de segunda linha/chave/evento. Sucesso so marca `delivered` com `eventId` numerico.
- **Esgotamento:** ao atingir `OUTBOX_MAX_ATTEMPTS`, outbox `failed` com causa nomeada e linha
  `queued→failed` com `last_error=hub_unavailable` (visivel para retry manual); para de tentar
  sozinho. `POST /queue/:id/retry` (hoje so `failed`) transiciona `failed→queued` e
  rearma/cria outbox `pending` com a mesma chave, resetando tentativas/backoff (`origin=retry`).
- **Cancel/delete/estado:** cancelar linha (`queued|published|downloading`) marca outbox ativo
  `cancelled` na mesma transacao; worker relê o estado da linha antes de publicar e nunca
  publica item cancelado/apagado (mesmo em corrida; executor tambem recusa `cancelled`).
  `DELETE`/delete de linha `failed|cancelled` cascateia outbox. `queue.reconcile` NAO pode
  marcar `torrent_missing` em linha com outbox `pending`.
- **Extend/watch concorrente:** com linha ativa `queued`/outbox `pending`, novo watch/grab da
  mesma release reaproveita a linha (sem segunda linha/chave); `extend` atualiza o `payload`
  JSON do outbox pendente para refletir `active_episodes`/selecao atual antes do envio. Outbox
  `failed`/linha `failed` nao bloqueia novo grab (nova linha/chave), executor deduplica por
  infohash.
- **Visibilidade:** sem mudar o shape wire/DTO (nao quebrar contracts/web): `last_error` e
  `state` atuais continuam refletindo `hub_unavailable`/`failed`; logs estruturados do outbox
  registram `download_id`, `attempt`, `status`, `next_attempt_at`, sem segredo/payload completo.

### 3. Fora de escopo

- Outbox generico para os outros 6 topicos (best-effort/notificacao; evolucao futura).
- Indice unico de idempotencia no hub `nervature` (hardening concorrente separado; replay
  sequencial do mesmo item ja e idempotente e o single-flight local evita concorrencia).
- UI/DTO novos, `transmission-add` metadata/paused, `player` DNS, mudancas em producao/Docker real.

## Owner paths

- `apps/api/src/db/migrations/<nova>.ts`, `migrations/index.ts`,
  `db/types/{queue.types,states}.ts`, `db/rows/queue.row.ts` ou novo row/store,
  `db/repositories/queue/` (outbox store + queue.repository/ports), `db/ports.queue.ts`,
  `db/nest.providers.ts`, `db/schema`/testes de contrato de schema.
- `apps/api/src/queue/{grab.service,grab.helpers,grab.extend,grab.payload,grab.providers,grab.deps}.ts`,
  `queue.lifecycle.ts`, `queue.reconcile.ts`, `queue.events.ts`, novo `outbox.service.ts` +
  providers/module, `active-episodes.ts` se preciso.
- `apps/api/src/config/config.ts` (knobs/env validados), `docs/contracts.md`,
  `docs/architecture.md`, `docs/runbook.md` (somente contrato do outbox).
- Testes API: `apps/api/test/queue/*`, `apps/api/test/importer/*` se fixtures, `migrations.spec`,
  `db/schema-contract.spec`, specs inline de queue/grab/reconcile/config.
- `TODO.md`, `spec/59-download-queued-outbox.md`, `spec/59-review-round1.md`.
- Wiring/harness aceitos no review round 1 (M-2): `apps/api/src/app.module.ts` e
  `apps/api/src/queue/queue.providers.ts` (registro do `OutboxModule`), `apps/api/test/db/lifecycle.spec.ts`,
  `apps/api/test/config/deployment-env.spec.ts` (censo de env), e os test doubles
  `apps/api/src/queue/grab.service.spec.ts`, `outbox.service.spec.ts`, `pack-wanted-journey.spec.ts`,
  `queue.cancel.{episode,pack}.spec.ts`, `queue.history.spec.ts`, `queue.service.spec.ts`,
  `subtitle-status.controller.spec.ts`, `series/series.service.spec.ts`,
  `downloads/download-all.service.spec.ts`, `test/queue/outbox-memory.ts`, `test/queue/grab/helpers.ts`
  (mocks de `QueueRepository`/`OutboxRepository` atualizados para `transitionFrom`/`rearmRetry`/`setUp`).

## Ban-list

- Sem cron/daemon/servico de host, sem `sudo`, sem `docker compose` como deploy/execucao de
  producao, sem script em container de servico, sem chamar Transmission direto pelo AniDeck.
- Nao alterar `contracts/http/queue-item.v1.json`/DTO wire sem necessidade (se mudar, pare e
  reporte antes); nao crescer `contracts-drift-baseline.json` para esconder deriva; nao relaxar
  testes existentes; nao editar migracoes antigas; nao fazer DDL em runtime fora de migration.
- Nao publicar item cancelado/apagado; nao marcar delivered sem eventId numerico; nao duplicar
  chave/linha/evento; nao logar payload completo/segredo; nao perder `last_error` atual da UI.
- Nao tocar checkout principal sujo/outras worktrees, producao, Docker real ou outros repos.
- Disco: pre-check `df -k /home`, piso `11010048 KiB`; nao cruzar em builds/testes.

## Aceite (medir antes/durante/depois, positivo + negativo)

1. **RED->GREEN hub fora no grab:** cria linha+outbox `pending` atomicamente, `attempts=1`,
   `next_attempt_at` futuro, linha `queued/last_error=hub_unavailable`, sem `published`; nenhuma
   linha/chave duplicada.
2. **Retry automatico + hub volta:** com clock/backoff fake, apos vencer o timer publish sai
   sozinho com a mesma chave; sucesso marca outbox `delivered`/`hub_event_id`, aplica
   `queued→published` + audit (origem grab) e tenta `episode.grabbed`; nada duplica.
3. **Ack perdido / duplicado do hub:** hub aceita e resposta falha (ou retorna
   `duplicado:true`) => sem `delivered` prematuro; retry usa mesma chave e valoriza o
   `eventId` retornado; um unico evento/linha.
4. **Restart/boot:** linha+outbox `pending` sobrevive a novo processo/servico; boot drena sem
   request e entrega; crash apos publish antes de marcar delivered e recuperado por replay.
5. **Esgotamento:** apos `OUTBOX_MAX_ATTEMPTS` com hub fora, outbox `failed` com causa e linha
   `queued→failed/hub_unavailable`; para de tentar; `POST /queue/:id/retry` rearma `pending`
   (mesma chave, attempts reset) e entrega quando hub volta; 4xx permanente falha nomeado.
6. **Cancel/delete/reconcile/extend/watch:** cancel marca outbox `cancelled` e zero publish
   posterior; delete cascadeia; reconcile ignora pending (sem `torrent_missing`); extend
   atualiza payload pendente; watch/grab concorrente reaproveita linha; sem chave/linha duplicada.
7. **Legado:** banco com `queued/hub_unavailable` sem outbox ganha `pending` no boot (ou vira
   `failed` nomeado se irrecuperavel); `down()`/migracao aditiva verificados; schema-contract e
   migracoes atualizados.
8. **Qualidade:** RED->GREEN medido por caso; `node scripts/gate.sh` PASS, `nx test api`, suites
   de queue/contract/migrations, `contract-drift --strict` sem deriva nova, `quality-baseline`
   justificado; commits locais convencionais com paths explicitos na branch
   `fix/download-queued-outbox`; reviewer separado read-only + gate do gestor; sem merge/push/
   deploy sem ok explicito do operador.

## TODO (processo)

- [done] Task 1 (core): migracao `queue_outbox` + store/row + `OutboxService` (boot/timer/backoff/
  single-flight/ack/esgotamento/config) + enqueue atomico e fast path do grab + config knobs;
  testes RED->GREEN de casos 1–5; commit local. Medido: RED 7/7 falhas; GREEN API 176 passed |
  1 skipped arquivos, 2114 passed | 1 skipped testes; `GATE: PASS` (8/10); quality PASS.
- [done] Task 2 (integracao): retry/cancel/delete/extend/watch/reconcile/legado + docs/contrato
  + testes casos 6–7 + suites/gate/contract-drift/quality; commit local.
  - [done] RED->GREEN casos 6–7 antes de integrar cancel/delete/reconcile/extend/watch/legado.
    Medido: RED 6/24 falhas (cancel pending, reconcile pending, extend/watch payload, legado
    pendente/irrecuperavel, reconcile unit); GREEN 24/24; API 177 passed | 1 skipped arquivos,
    2122 passed | 1 skipped testes; foco 7 arquivos 71/71; `GATE: PASS` (8/10); `contract-drift
    --strict` 0 new; quality PASS; disco 24.70M KiB livres (piso 11.01M).
- [pending] Reviewer separado read-only + correcoes/re-review; gate do gestor; merge/push/deploy
  so com ok do operador.
