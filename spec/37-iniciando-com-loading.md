# Spec 37 — "Iniciando download" sempre com loading no botão

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree. TDD. Sem push, merge, deploy.

## Contrato

Sempre que a tag do episódio disser **"Iniciando download"**, o botão do canto deve mostrar o loading indeterminado (spinner/anel girando), não um arco determinístico de 0%.

Caso encontrado: `apps/web/src/tv/episode/episode-card/service/slotSpec.ts:57-65` só devolve spinner quando `transferKind` está em `NO_SAMPLE` ou `percent === null`. Um veredito `stalled` com `percent: 0` cai em `progress` com 0%, enquanto `apps/web/src/tv/episode/statusTag.ts:28-33` (sem evidência: `moving` ou percent>0) mostra "Iniciando download". Resultado: tag de início + arco parado em 0.

## Owner paths (escrita permitida)

- `apps/web/src/tv/episode/episode-card/service/slotSpec.ts`
- `apps/web/src/tv/episode/episode-card/service/facade.ts` somente se o mapeamento exigir
- Testes: `facade.test.ts`, `slotSpec` spec existente, `EpisodeCard.test.tsx`

## Ban-list

- Não mudar o texto "Iniciando download", o arredondamento 99/100, `statusTag.ts`, `useEpisodeTransfers.ts`, `useEpisodeActions.ts`, CSS, backend, hub ou infra.
- Não transformar 99% real em spinner; não esconder progresso quando há evidência (`moving` ou percent>0).
- Não usar skip/timer falso; sem commit/push/merge.

## Critério de aceite (TDD)

1. **RED:** teste com veredito `{kind:'stalled', percent:0}` e card `downloading`: tag "Iniciando download", ring deve ser `spinner` (`tv-series-cancel-ring`), sem `data-download-progress`; contra o código original falha por receber `{kind:'progress', percent:0}`.
2. Também cobrir `{kind:'stalled', percent:null}`, `{kind:'absent'}` e `{kind:'undetermined'}`: todos spinner, sem arco.
3. Quando há evidência real (`moving` com percent>0, `stalled` com percent>0): continua `progress` com o percentual, sem spinner de início.
4. Caso `preparing` e `missing` com pending: spinner de início já existente preservado.
5. 99% durante download e 100% só no fim continuam intactos; tag `baixando N%` nunca regride para "Iniciando download".
6. Suíte web completa e `node scripts/gate.sh` com `GATE: PASS`, números reais.
7. `git diff --stat`/`git status --short` com só arquivos autorizados; nenhum commit.

## Formato de saída

Curto: RED com trecho, GREEN, suíte/gate com números, diff stat.
