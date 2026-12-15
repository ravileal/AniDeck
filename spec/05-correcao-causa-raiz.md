# Spec 05 — corrigir a causa raiz (GREEN)

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree. GREEN do TDD, logo após `spec/04-reproducao-vermelha.md`.

## Contrato

Fazer o teste de regressão de `apps/web/src/tv/episode/EpisodeCard.test.tsx` passar modificando APENAS a causa raiz confirmada por execução: `apps/web/src/tv/episode/state.ts:248-279` (`queueStep`). Nenhuma correção de sintoma, nenhuma reescrita ampla.

Evidência já medida (não refaça a descoberta, use-a): com a amostra gravada de `download.progress` o veredito real é `{kind:'moving', percent:43}` e `row.downloadPercent === 43`; `row.ts:227` não descarta; `queueStep` devolve `{kind:'preparing'}` porque a fase do row é `queued`/`preparing`, e perde `percent` e `transfer`. O botão TV então não recebe `data-download-progress`.

## Owner paths (escrita permitida)

- `apps/web/src/tv/episode/state.ts` — produção, alvo único do fix.
- Se e somente se necessário para o estado chegar ao anel: `apps/web/src/tv/episode/episode-card/service/facade.ts` (com justificativa por `arquivo:linha` no relatório).
- `apps/web/src/tv/episode/EpisodeCard.test.tsx` — apenas para trocar as asserções diagnósticas de bug pelas asserções do comportamento correto nas linhas que hoje dizem `kind: 'preparing'` / `not.toHaveProperty('percent')` / `not.toHaveProperty('transfer')`.

## Ban-list

- Não editar CSS, `tvSeries.css`, `slotSpec.ts`, `row.ts`, `transfer*.ts`, `EpisodeDownloadButton.tsx` ou testes de outros componentes.
- Não enfraquecer, pular ou apagar o teste de regressão; não trocar a amostra real por `percent` inventado.
- Não usar `it.skip`, `test.todo`, jest/vitest `fakeTimers` para esconder o caso.
- Não commitar, fazer merge, rebase ou push.
- Não mexer em outra worktree nem na branch `develop`.

## Critério de aceite

1. `apps/web/src/tv/episode/state.ts` continua puro: sem React, fetch, DOM ou relógio novo.
2. Com fase `queued`/`preparing` **e** veredito utilizável (`moving` ou `stalled` com percentual), `queueStep` devolve estado `downloading` com `percent` real, `transfer` igual ao veredito e `playable`/`cancelable` coerentes com o contrato existente; o anel do cancelar passa a ser de progresso.
3. Sem amostra utilizável (veredito `undetermined`/`absent`/`queued`/`not_started` ou `null`), o estado continua `preparing` com spinner e **sem** `data-download-progress` — asserção negativa preservada.
4. Fases `downloading`, `importing`, `failed`, `arrived` e os demais estados mantêm o comportamento atual; nenhuma regressão nos testes existentes de `state`/`facade`/`EpisodeCard`.
5. As asserções diagnósticas do teste RED que descreviam o bug são invertidas para descrever o comportamento correto; ANTES/DURANTE/DEPOIS e as asserções positivas e negativas seguem intactas.
6. Comandos executados e saídas: o teste específico verde (`pnpm exec vitest run src/tv/episode/EpisodeCard.test.tsx -t "progresso visível no botão"`) e a suíte `pnpm -s exec nx test web` sem falhas novas. Números reais de passagem, não "deve passar".
7. `git diff --stat` e `git status --short` mostrando só os arquivos autorizados.

## Formato de saída

Curto: arquivos alterados, o que mudou em `queueStep`, saída dos dois comandos com contagem de testes, e diff stat. Não declarar "pronto" sem os números medidos.
