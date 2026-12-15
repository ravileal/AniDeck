# Spec 21 — recuperar completion perdido na leitura da fila (RED→GREEN)

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree. TDD. Sem push, merge, deploy, mudança de hub/nginx.

## Contrato

Corrigir o 100% travado quando o webhook `download.completed` virou `permanent_failure` e o watchdog está pausado. A correção é em processo, na leitura da fila: para linhas vivas (`published|downloading`) com hash, sondar o Transmission (com throttle) e, se o torrent estiver concluído, chamar `events.complete()` com o mesmo payload do watchdog — sem republicar `download.completed`.

Desenho já aprovado em `spec/20`: não mexer no hub, no nginx nem no segredo do subscriber.

## Owner paths (escrita permitida)

- `apps/api/src/queue/queue.completion-recovery.ts` (novo serviço, única decisão de recuperação).
- `apps/api/src/queue/queue.reads.ts`, `apps/api/src/queue/queue.stream.service.ts` (chamadas ao serviço; sem duplicar regra).
- `apps/api/src/queue/torrent-watchdog.service.ts` (extrair helper `isFinished` para módulo compartilhado, se necessário).
- `apps/api/src/queue/queue.completion-recovery.spec.ts` (novo teste de regressão).
- `apps/api/src/queue/queue.module.ts` apenas para registrar o serviço.

## Ban-list

- Não editar `infra/**`, nginx, media-stack, hub, `apps/web/**`, `packages/**`.
- Não usar `pausedAt` como gatilho de recuperação; pausada continua pausada.
- Não recuperar linhas `queued` (não elegíveis no watchdog).
- Não republicar `download.completed`; não gerar segundo `media.imported`.
- Não enfraquecer teste existente, não usar skip/fake timer para esconder caso.

## Critério de aceite (TDD)

1. **RED first:** escrever `queue.completion-recovery.spec.ts` com o cenário medido e executá-lo contra o código original, mostrando `FAIL` pela asserção comportamental (linha segue `published`, zero `complete()`/importer), não por erro de import/typo.
2. **ANTES:** linha `published` com hash, watchdog `paused`, tentativas de `download.completed` esgotadas, spies de `complete`/importer/publish em zero, nenhum `media.imported`.
3. **DURANTE:** leitura da fila dispara a sonda; torrent `found` com `complete` (ou `stopped` a 100%); linha entra em `importing`, importer acionado uma vez, sem strikes.
4. **DEPOIS:** linha `imported`; `events.complete()` exatamente 1x, importer 1x, zero `download.completed` novo, zero swap/strike; segunda leitura não importa de novo.
5. **Negativos:** torrent `no_peers`/`percent<100`, linha `queued`, linha com `pausedAt`, probe `null` → nenhuma escrita, nenhum `complete()`, nenhum import.
6. Regra de progresso extraída para um único helper, consumido pelo watchdog e pela recuperação; sem segundo ponto de decisão.
7. Probe com throttle ~60 s por hash e falha `null` sem efeito; nenhum polling novo, nenhum timer de host.
8. Suíte `api` completa e `node scripts/gate.sh` com `GATE: PASS` (8/10 etapas), números reais.
9. `git diff --stat`/`git status --short` com só os arquivos autorizados; nenhum commit.

## Formato de saída

Curto: comando RED e trecho da falha, comportamento do GREEN, contagens da suíte e do gate, diff stat. Não declarar pronto sem o RED medido antes da implementação.
