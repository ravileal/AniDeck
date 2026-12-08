# Spec 05 — DELETE que falha precisa releer a temporada

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

## Contrato

`useSeriesRemoval.ts:191-195` (`proof.removed === false`) e `:199-203` (`settlement.action === null`) encerram com notice e `return`, sem `invalidate`/`reload`. O card continua com o arquivo antigo, o estado diverge do disco e o próximo download bate em `target_exists`. Também há `return` silencioso em `:159-164` para guardas.

1. Todo caminho que termina o DELETE (sucesso, prova negativa, assentamento sem ação e guardas) deve deixar a tela coerente com a realidade: invalidate + reload quando a operação chegou à API; quando a guarda impediu a chamada, ao menos limpar o estado local e registrar o motivo observável.
2. A notice pode continuar aparecendo, mas não pode ser o único efeito: ela não substitui a releitura.
3. O `removingDelete` precisa ser limpo em **todos** os caminhos, inclusive erro lançado, sem deixar a linha presa em “removendo”.
4. Não mudar o contrato HTTP do DELETE (204) nem a confirmação em dois cliques.

## Owner paths

- `apps/web/src/tv/series-screen/useSeriesRemoval.ts`
- `apps/web/src/tv/series-screen/useSeriesRemoval.test.ts`
- `apps/web/src/api/series/removal.ts`
- `apps/web/src/pages/useArmedDelete.ts`

## Ban-list

- `apps/api/src/**`
- `apps/web/src/tv/TvSeriesPage.test.tsx`
- `apps/web/src/tv/episode/state.ts`
- `apps/web/src/tv/episode/actions.ts`
- `apps/web/src/tv/episode/episode-card/**`

## Critério de aceite

- Teste falhando antes e passando depois para `confirmRemoval → {removed:false, reason:'file_still_there'}`: `reload` e `invalidate` chamados, `removingDelete` limpo, notice aberta (asserção positiva e negativa).
- Teste para `refreshAfterRemoval → {action:null}`: mesma exigência.
- Teste para guarda (sem arquivo / outra remoção em andamento): sem POST, sem estado preso, motivo observável.
- Placar ANTES/DURANTE/DEPOIS com o que deve e o que não deve existir.
- `node scripts/gate.sh` → `GATE: PASS` com número real.
- UM commit em `fix/removal-reload`, mensagem convencional, `git add` explícito, `git status` limpo.
