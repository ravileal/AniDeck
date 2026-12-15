Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 46 — Import assíncrono do `download.completed` (resposta rápida + dedupe em voo)

## Problema (medido em produção, 2026-12-13)

O handler de `POST /api/v1/events/download.completed` só responde depois que o import inteiro termina (cópia no HDD, ~930 MB). O hub desiste em 30 s (`timeout_ms` do subscriber), retenta até 5× e cada retry dispara uma cópia concorrente do mesmo arquivo (5 `.part` simultâneos medidos), com timeouts em cascata no banco. O import termina do lado do AniDeck, mas a entrega do hub nasce `permanent_failure`.

## Contrato da mudança

Ponto único de mudança: `QueueEventService.complete` (`apps/api/src/queue/queue.events.ts:75-116`). Ele passa a:

1. **Claim síncrono** (antes de responder): resolver o item, aplicar os early-outs existentes (`unknown_download`, `already_imported`, `not_eligible`) e persistir a transição `→importing`. Responde com outcome novo.
2. **Despacho em background**: o corpo atual do try (`importer.import` + transições finais `imported|failed|downloading`) roda fire-and-forget, com `.catch` logado — nunca derruba o processo nem a resposta já enviada.
3. **Trava em voo por hash**: `Map<key, Promise>` no `QueueEventService`, adquirida **antes** de resolver (espelhar `WatchPreparer.start`, `apps/api/src/watch/watch.preparer.ts:53-65`): chave = `normaliseInfoHash(reportedHash(payload))`, fallback `download_id` e, sem hash, id do item após resolver. Duplicata com a chave presente retorna na hora, **sem aguardar** o voo.
4. **Outcome novo** em `CompletionOutcome` (`apps/api/src/queue/queue.contracts.ts:47-56`): `accepted` (claim feito, import rodando) e `already_importing` (duplicata em voo). Os demais outcomes ficam como estão.
5. **Costura de teste**: `whenIdle(): Promise<void>` no `QueueEventService` (espelhar `WatchPreparer.whenIdle`), para os specs aguardarem o background drenar.
6. **Recuperação de crash**: linhas presas em `importing` são invisíveis a watchdog e recovery. No bootstrap, re-despachar `complete()` para cada linha em `importing` (o caminho que aceita `importing` já existe em `queue.events.ts:83`) — seguir o padrão de `LibraryBootScanService.onApplicationBootstrap` (`void this.start()`, nunca bloqueia o boot).

Consequência assumida: depois do 2xx, o hub não retenta — falha de import é observável na linha (`failed`, ou `downloading` no deferral `download_dir_missing`). HMAC/assinatura e validações 400/401 seguem síncronos na base (`packages/event-hub/src/subscriber.controller.ts:55-65`), intocados.

## Owner paths (só estes)

- `apps/api/src/queue/queue.events.ts` (dispatch + trava + whenIdle + re-dispatch de boot)
- `apps/api/src/queue/queue.contracts.ts` (outcomes novos)
- `apps/api/src/queue/queue.ports.ts` / `queue.providers.ts` (só wiring da trava/clock se precisar)
- Testes: `apps/api/test/queue/download-completed.spec.ts`, `apps/api/test/queue/helpers.ts` (importer gated), e ajustes de `await whenIdle()` onde o async quebrar specs existentes (`queue.completion-recovery.spec.ts`, `torrent-watchdog.service.spec.ts`, `test/importer/events.spec.ts`)

## Ban-list (não tocar)

- `packages/event-hub/**` (base controller/verifier)
- `packages/domain/**` (estados e edges — `importing` já existe e já é aceito)
- `apps/api/src/db/**` (port de transição/CAS fica para outra frente; trava em processo resolve o caso single-instance)
- `apps/api/src/importer/**` core de cópia e `download-completed.controller.ts` (a mudança é no service, não no controller)

## Critério de aceite (antes/durante/depois, asserção dupla)

- **A1 resposta rápida:** com o importer bloqueado (gate), o POST retorna 200 `accepted` **antes** do import terminar; DURANTE: linha em `importing`. Negativo: nenhuma resposta de import ainda, nenhum `imported`.
- **A2 duplicata em voo:** segundo POST com o mesmo hash durante o voo → 200 `already_importing` imediato, importer chamado **exatamente 1×** no total. Negativo: sem segunda chamada, sem transições extras.
- **A3 pós-import:** POST repetido após `imported` → `already_imported`, importer continua 1× (spec existente, ajustada com `whenIdle`).
- **A4 negativos preservados:** hash desconhecido → `unknown_download`; estados não elegíveis → `not_eligible`; HMAC inválido segue 401 síncrono.
- **A5 falha do importer:** `imported:false` → DEPOIS `failed` (negativo: não `imported`); `download_dir_missing` → DEPOIS volta pra `downloading` (deferral preservado).
- **A6 crash recovery:** linha pré-semeada em `importing` → sweep de boot re-despacha → DEPOIS `imported`, importer 1× para o item.
- **A7 chamadores existentes:** watchdog e completion-recovery seguem verdes (com `whenIdle` onde preciso), sem afrouxar asserção nenhuma.
- **A8 suíte:** `pnpm -s exec nx test api` verde; `node scripts/gate.sh` → `GATE: PASS` rodado pelo gestor.

## Fora de escopo

- CAS no `transition()` do banco; handler assíncrono no controller (dispatch fica no service); mudanças no hub (`timeout_ms`) ou no provisionamento de subscribers.
