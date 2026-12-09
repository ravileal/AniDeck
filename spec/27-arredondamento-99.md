# Spec 27 — não pintar 100% enquanto o torrent ainda baixa

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree. TDD. Sem push, merge, deploy.

## Contrato

Hoje `apps/web/src/api/transfer.ts:102-105` arredonda 99,x para 100 e `:135-136` usa esse percentual arredondado como prova de conclusão, fazendo a tag dizer "baixando 100%" e o arco pintar 100% enquanto ainda há bytes pendentes. Corrigir para que, enquanto `leftBytes > 0`, o percentual exibido seja no máximo **99** e o veredito continue `moving`/`stalled` — nunca `arrived`. 100% só quando o download realmente terminou (`leftBytes<=0`, seeding/status terminal ou phase `importing`).

## Owner paths (escrita permitida)

- `apps/web/src/api/transfer.ts`
- `apps/web/src/api/series/download.ts` se o mesmo helper for usado (declarar no relatório; se não tiver consumidor, deixar quieto)
- Testes: `apps/web/src/api/transfer.test.ts`, `apps/web/src/tv/episode/state.test.ts`, `apps/web/src/tv/episode/statusTag.test.ts` e/ou `apps/web/src/pages/queue-screen/EpisodeDownloadButton.test.tsx`
- `apps/web/src/tv/episode/statusTag.ts` somente se a tag usar outro valor que não o do veredito — justificar por `arquivo:linha`.

## Ban-list

- Não editar `apps/web/src/tv/episode/episode-card/service/stateActionConfig.ts` nem `tagOrb.ts` nem a branch de cancelamento em `statusTag.ts` — frente do outro agente/revisor.
- Não mexer em CSS, backend, infra ou hub.
- Não enfraquecer testes existentes de 100% real; não usar skip/timer falso.

## Critério de aceite (TDD)

1. **RED:** escrever teste com amostra real de 99,x% e `leftBytes>0`, `rateDownload>0`; executar contra o código original e mostrar `FAIL` com `expected 99 to be 100` ou veredito `arrived` indevido — não erro de import.
2. Decisão de conclusão passa a usar dado cru (`leftBytes<=0` / status terminal), não `Math.round`; o helper é único e consumido por tag e arco.
3. ANTES: sem amostra → sem percent, sem arco de progresso.
4. DURANTE: 99,6% com bytes pendentes → tag e atributo `data-download-progress` com **99**, veredito `moving`/`stalled`, nunca `arrived`, nunca `100`.
5. DEPOIS: 100% com `leftBytes<=0` (ou phase `importing`) → veredito `arrived`, tag/arco 100%, como hoje.
6. Negativos: `leftBytes>0` com `rateDownload=0` (parado) continua sem conclusão; amostra antiga não vira 100.
7. Testes existentes que fixavam 100% arredondado atualizados apenas onde o comportamento mudou, com justificativa.
8. Suíte web completa e `node scripts/gate.sh` com `GATE: PASS` (skips conhecidos), números reais.
9. `git diff --stat`/`git status --short` com só os arquivos autorizados; nenhum commit.

## Formato de saída

Curto: comando RED com trecho da falha, GREEN, suíte e gate com números, diff stat. Não declarar pronto sem o RED medido.
