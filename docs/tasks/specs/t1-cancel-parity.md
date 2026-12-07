Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# T1 — Paridade cancelar ≈ remover

Worktree `/home/ravi/projects/.worktrees/anime-tracker-cancel-parity`, branch `feat/cancel-parity`. Sem push.

## Leia antes
- `docs/tasks/cancel-parity-plan.md`
- `apps/web/src/tv/episode/episode-card/media-item/double-button/stateActionConfig.ts` (entradas cancel-*)
- `apps/web/src/tv/episode/episode-card/service/slotSpec.ts` (blocked/ícone/ring do cancel)
- `apps/web/src/tv/episode/episode-card/media-item/double-button/DoubleButton.tsx` (iconFor)
- `apps/web/src/tv/episode/episode-card/media-item/glyphs.tsx` (ConfirmGlyph/StopGlyph)
- `apps/web/src/tv/episode/useRowSubfocus.ts` (pressCancel/isConfirming/question)
- `apps/web/src/pages/useArmedDelete.ts` + `DELETE_ARM_MS` em `apps/web/src/components/undo.tsx` (padrão do timer do delete)
- `apps/web/src/tv/tvSeries.css` regras `[data-card-cancel-busy]`/`[data-card-cancel-confirming]` (~L488) e exceção do `.tv-series-cancel` (~L851)

## Contrato
1. **Config**: `cancel-pending` secondary vira `{action:'cancel', mode:'bloqueado', phase:'pending'}`. `slotSpec` continua emitindo ring danger spinner + `data-cancel-busy`/`data-download-busy` como hoje; `blocked=true` (DoubleButton renderiza `disabled`). Evaluator continua recusando press (teste atual deve seguir verde ou ser ajustado só na expectativa de mode).
2. **Ícone armed**: em `cancel-confirming`, o secondary usa o glifo de confirmação (check) em vez do stop — mesmo treatment do delete armed. Label/title/data inalterados.
3. **Timer**: `useRowSubfocus` arma um timeout de `DELETE_ARM_MS` ao entrar em confirming (pressCancel 1º press e caminho de teclado `ask`); ao expirar, limpa a pergunta (volta a idle sem executar). Limpar o timer em: novo arm, `answerCancel`, `leave`, troca de entrada que sai do cancel, e unmount. Padrão igual ao de `useArmedDelete` (ref do timer, clearTimeout).
4. **CSS**: remover a regra `pointer-events: none` de `[data-card-cancel-busy='true']`/`[data-card-cancel-confirming='true']` e a exceção `pointer-events: auto` do `.tv-series-cancel` nesses estados. Manter demais estilos (cursor etc.) e ajustar comentários que ficarem falsos em 1 linha.
5. **Testes**: ajuste/adicione conforme necessário — unitários de config/facade (mode bloqueado, blocked true, ícone armed), timer (fake timers: confirma → avança 3000ms → não está mais confirming; executa antes → handler chamado), TvSeriesPage (asserções cssRule das regras removidas invertidas). Não enfraquecer asserções além das regras removidas.

## Prova
`pnpm -s exec nx test web --skip-nx-cache -- --run src/tv/episode/episode-card/service src/tv/episode/EpisodeCard.test.tsx src/tv/episode/statusTag.test.ts src/tv/TvSeriesPage.test.tsx` + typecheck + `pnpm quality` nos tocados, verdes. Commit paths explícitos. Reporte status/arquivos/testes/commit/preocupações.
